/**
 * opencode-project-litellm — partie TUI (`./tui`)
 *
 * Enregistre les commandes slash `/start-projet` et `/cout-projet` dans le TUI.
 * Le résultat s'affiche dans une popup (`context.ui.dialog.alert`) — aucun
 * appel LLM n'est effectué.
 *
 *  - `/start-projet [nom]` : génère une clé LLM dédiée via LiteLLM
 *    (POST /key/generate, tous les modèles), écrit `.project` dans le dossier
 *    courant. La partie serveur réinjecte ensuite la clé et les modèles.
 *  - `/cout-projet` : affiche les dépenses de la clé du projet (spend en $,
 *    nombre de tokens prompt/completion/total, requêtes journalisées).
 */

import { Plugin } from "@opencode/plugin/tui"
import fs from "node:fs"
import path from "node:path"

const PROJECT_FILE = ".project"
const FETCH_TIMEOUT_MS = 20000

interface ProjectFile {
  key: string
  keyAlias: string
  baseUrl: string
  createdAt: string
  models: string[]
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function normalizeBaseUrl(value: unknown, fallback: string): string {
  const raw = typeof value === "string" && value.length > 0 ? value : fallback
  return raw.replace(/\/+$/, "")
}

function readProject(dir: string): ProjectFile | null {
  try {
    const file = path.join(dir, PROJECT_FILE)
    if (!fs.existsSync(file)) return null
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"))
    if (!parsed || typeof parsed.key !== "string" || !parsed.key) return null
    return parsed as ProjectFile
  } catch {
    return null
  }
}

async function litellmFetch(baseUrl: string, apiKey: string, route: string, init?: { method?: string; body?: unknown }): Promise<any> {
  const res = await fetch(`${baseUrl}${route}`, {
    method: init?.method ?? "GET",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  })
  const text = await res.text()
  if (!res.ok) throw new Error(`LiteLLM ${route} -> HTTP ${res.status}: ${text.slice(0, 200)}`)
  return text ? JSON.parse(text) : {}
}

async function listModelIds(baseUrl: string, apiKey: string): Promise<string[]> {
  const res = await litellmFetch(baseUrl, apiKey, "/v1/models")
  const ids: string[] = []
  for (const raw of asRecord(res).data ?? []) {
    const m = asRecord(raw)
    if (typeof m.id === "string" && (!m.mode || m.mode === "chat")) ids.push(m.id)
  }
  return ids
}

async function startProjet(dir: string, opts: { litellmApiKey?: string; litellmBaseUrl?: string }, name?: string): Promise<string> {
  const baseUrl = normalizeBaseUrl(opts.litellmBaseUrl, "http://localhost:4000")
  const masterKey = opts.litellmApiKey ?? process.env.LITELLM_MASTER_KEY ?? process.env.LITELLM_API_KEY ?? ""
  if (!masterKey) throw new Error("Clé API LiteLLM manquante : paramètre global `litellmApiKey` requis.")

  const modelIds = await listModelIds(baseUrl, masterKey)
  if (modelIds.length === 0) throw new Error(`Aucun modèle trouvé sur ${baseUrl}/v1/models`)

  const alias = name?.trim() || `projet-${path.basename(dir)}-${Date.now().toString(36)}`
  const generated = await litellmFetch(baseUrl, masterKey, "/key/generate", {
    method: "POST",
    body: {
      key_alias: alias,
      models: modelIds,
      metadata: { project_dir: dir, created_by: "opencode-project-litellm" },
    },
  })
  const key = typeof generated?.key === "string" ? generated.key : undefined
  if (!key) throw new Error(`Réponse /key/generate sans champ "key"`)

  const project: ProjectFile = {
    key,
    keyAlias: alias,
    baseUrl,
    createdAt: new Date().toISOString(),
    models: modelIds,
  }
  fs.writeFileSync(path.join(dir, PROJECT_FILE), JSON.stringify(project, null, 2) + "\n", "utf8")

  return [
    `Projet initialisé dans ${dir}`,
    `Clé LLM générée (alias: ${alias}) :`,
    key,
    `Modèles autorisés (${modelIds.length}) : ${modelIds.join(", ")}`,
    ``,
    `Le provider "litellm-projet" est réinjecté dans OpenCode pour ce dossier (clé + modèles avec coûts et fenêtres).`,
  ].join("\n")
}

async function coutProjet(dir: string, opts: { litellmApiKey?: string; litellmBaseUrl?: string }): Promise<string> {
  const project = readProject(dir)
  if (!project) throw new Error(`Aucun fichier .project dans ${dir} — lancez d'abord /start-projet.`)
  const baseUrl = normalizeBaseUrl(opts.litellmBaseUrl, project.baseUrl)
  const masterKey = opts.litellmApiKey ?? process.env.LITELLM_MASTER_KEY ?? process.env.LITELLM_API_KEY ?? ""
  const authKey = masterKey || project.key

  const info = await litellmFetch(baseUrl, authKey, `/key/info?key=${encodeURIComponent(project.key)}`)
  const keyInfo = asRecord(info.info)
  const spend = typeof keyInfo.spend === "number" ? keyInfo.spend : 0
  const totalSpend = typeof keyInfo.total_spend === "number" ? keyInfo.total_spend : spend
  const maxBudget = typeof keyInfo.max_budget === "number" ? keyInfo.max_budget : null
  const modelSpend = asRecord(keyInfo.model_spend)

  // Tokens et dépenses depuis les journaux de requêtes
  let requests = 0
  let sumSpend = 0
  let promptTokens = 0
  let completionTokens = 0
  let totalTokens = 0
  const perModel: Record<string, { spend: number; tokens: number }> = {}
  try {
    const logs = await litellmFetch(baseUrl, authKey, `/spend/logs?api_key=${encodeURIComponent(project.key)}`)
    const rows = Array.isArray(logs) ? logs : []
    for (const row of rows) {
      const r = asRecord(row)
      requests++
      if (typeof r.spend === "number") sumSpend += r.spend
      if (typeof r.prompt_tokens === "number") promptTokens += r.prompt_tokens
      if (typeof r.completion_tokens === "number") completionTokens += r.completion_tokens
      if (typeof r.total_tokens === "number") totalTokens += r.total_tokens
      const group = typeof r.model_group === "string" ? r.model_group : "?"
      perModel[group] = perModel[group] ?? { spend: 0, tokens: 0 }
      if (typeof r.spend === "number") perModel[group].spend += r.spend
      if (typeof r.total_tokens === "number") perModel[group].tokens += r.total_tokens
    }
  } catch {
    // journaux illisibles : on affiche au moins le spend de la clé
  }

  const lines = [
    `Dépenses du projet ${dir}`,
    `Clé : ${project.keyAlias ?? "?"} (${project.key})`,
    ``,
    `Coût : ${sumSpend > 0 ? sumSpend.toFixed(6) : spend.toFixed(6)} $ (total_spend clé : ${totalSpend.toFixed(6)} $)`,
    `Budget max : ${maxBudget !== null ? `${maxBudget} $` : "illimité"}`,
    ``,
    `Tokens : ${totalTokens} au total (${promptTokens} prompt + ${completionTokens} completion)`,
    `Requêtes journalisées : ${requests}`,
  ]
  const modelEntries = Object.entries(perModel)
  if (modelEntries.length > 0) {
    lines.push(``, `Par modèle :`)
    for (const [model, v] of modelEntries) {
      lines.push(`- ${model} : ${v.spend.toFixed(6)} $ · ${v.tokens} tokens`)
    }
  }
  const keyModelSpend = Object.entries(modelSpend)
  if (keyModelSpend.length > 0) {
    lines.push(``, `model_spend (clé) :`)
    for (const [model, value] of keyModelSpend) {
      if (typeof value === "number") lines.push(`- ${model} : ${value.toFixed(6)} $`)
    }
  }
  return lines.join("\n")
}

export default Plugin.define({
  id: "opencode-project-litellm.tui",
  setup(context: any) {
    const dir: string = context.location?.directory ?? context.data?.location?.default()?.directory ?? process.cwd()
    const opts = asRecord(context.options)

    const show = async (title: string, fn: () => Promise<string>) => {
      try {
        const message = await fn()
        await context.ui.dialog.alert({ title, message })
      } catch (err) {
        await context.ui.dialog.alert({
          title,
          message: `Erreur : ${err instanceof Error ? err.message : String(err)}`,
        })
      }
    }

    context.keymap.layer(() => ({
      mode: "global",
      commands: [
        {
          id: "litellm-projet.start",
          title: "Initialiser le projet LiteLLM (.project + clé + modèles)",
          group: "LiteLLM Projet",
          palette: true,
          suggested: true,
          slash: { name: "start-projet", arguments: true },
          run: async (input?: string) => {
            await show("/start-projet", () => startProjet(dir, opts, input))
          },
        },
        {
          id: "litellm-projet.cout",
          title: "Dépenses et tokens de la clé du projet",
          group: "LiteLLM Projet",
          palette: true,
          suggested: true,
          slash: { name: "cout-projet" },
          run: async () => {
            await show("/cout-projet", () => coutProjet(dir, opts))
          },
        },
      ],
    }))
  },
})
