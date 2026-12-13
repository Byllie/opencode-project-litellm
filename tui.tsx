/**
 * opencode-project-litellm — partie TUI (`./tui`)
 *
 * - `/projet-litellm [nom]` : menu (dialog select) :
 *     - "Démarrer le projet"   : clé LLM dédiée (tous les modèles) dans `.plugin-opencode-litellm`
 *     - "Dépenses du projet"   : spend + tokens depuis LiteLLM, détail par modèle
 *     - "Checkpoint"           : enregistre un checkpoint nommé (snapshot coût/tokens)
 *     - "Supprimer les checkpoints"
 * - Sidebar (colonne de droite, en plus du contenu existant) : coût du PROJET
 *   (in/out tok + $) et intervalles entre checkpoints.
 */

import { Plugin } from "@opencode/plugin/tui"
import { Show, For, createMemo, createSignal } from "solid-js"
import fs from "node:fs"
import path from "node:path"

const CONFIG_FILE = ".plugin-opencode-litellm"
const FETCH_TIMEOUT_MS = 20000

interface Checkpoint {
  name: string
  at: string
  spend: number
  prompt: number
  completion: number
}

interface ProjectConfig {
  key: string
  keyAlias: string
  baseUrl: string
  createdAt: string
  models: string[]
  checkpoints: Checkpoint[]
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

function readConfig(dir: string): ProjectConfig | null {
  try {
    const file = path.join(dir, CONFIG_FILE)
    if (!fs.existsSync(file)) return null
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"))
    if (!parsed || typeof parsed.key !== "string" || !parsed.key) return null
    if (!Array.isArray(parsed.checkpoints)) parsed.checkpoints = []
    return parsed as ProjectConfig
  } catch {
    return null
  }
}

function writeConfig(dir: string, cfg: ProjectConfig): void {
  fs.writeFileSync(path.join(dir, CONFIG_FILE), JSON.stringify(cfg, null, 2) + "\n", "utf8")
}

async function litellmFetch(baseUrl: string, apiKey: string, route: string, init?: { method?: string; body?: unknown }): Promise<any> {
  const res = await fetch(`${baseUrl}${route}`, {
    method: init?.method ?? "GET",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  })
  const text = await res.text()
  if (!res.ok) throw new Error(`LiteLLM ${route} -> HTTP ${res.status}`)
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

/** Totaux actuels du projet depuis LiteLLM (spend clé + tokens des logs). */
async function projectTotals(baseUrl: string, authKey: string, key: string) {
  const info = await litellmFetch(baseUrl, authKey, `/key/info?key=${encodeURIComponent(key)}`)
  const ki = asRecord(info.info)
  const spend = typeof ki.spend === "number" ? ki.spend : 0
  let prompt = 0, completion = 0, total = 0, requests = 0
  const perModel: Record<string, { spend: number; tokens: number; req: number }> = {}
  try {
    const logs = await litellmFetch(baseUrl, authKey, `/spend/logs?api_key=${encodeURIComponent(key)}`)
    for (const row of Array.isArray(logs) ? logs : []) {
      const r = asRecord(row)
      requests++
      if (typeof r.prompt_tokens === "number") prompt += r.prompt_tokens
      if (typeof r.completion_tokens === "number") completion += r.completion_tokens
      if (typeof r.total_tokens === "number") total += r.total_tokens
      const g = typeof r.model_group === "string" ? r.model_group : "?"
      perModel[g] = perModel[g] ?? { spend: 0, tokens: 0, req: 0 }
      if (typeof r.spend === "number") perModel[g].spend += r.spend
      if (typeof r.total_tokens === "number") perModel[g].tokens += r.total_tokens
      perModel[g].req++
    }
  } catch {}
  return { spend, prompt, completion, total, requests, perModel }
}

async function startProjet(dir: string, opts: any, name?: string): Promise<string> {
  const baseUrl = normalizeBaseUrl(opts.litellmBaseUrl, "http://localhost:4000")
  const masterKey = opts.litellmApiKey ?? process.env.LITELLM_MASTER_KEY ?? process.env.LITELLM_API_KEY ?? ""
  if (!masterKey) throw new Error("litellmApiKey requis (options du plugin)")
  const modelIds = await listModelIds(baseUrl, masterKey)
  const alias = name?.trim() || `projet-${path.basename(dir)}-${Date.now().toString(36)}`
  const generated = await litellmFetch(baseUrl, masterKey, "/key/generate", {
    method: "POST",
    body: { key_alias: alias, models: modelIds, metadata: { project_dir: dir } },
  })
  const key = typeof generated?.key === "string" ? generated.key : undefined
  if (!key) throw new Error("pas de clé dans la réponse /key/generate")
  const cfg: ProjectConfig = {
    key, keyAlias: alias, baseUrl, createdAt: new Date().toISOString(), models: modelIds, checkpoints: [],
  }
  writeConfig(dir, cfg)
  return `Projet initialisé — clé ${key} — ${modelIds.length} modèles`
}

async function coutProjet(dir: string, opts: any): Promise<string> {
  const cfg = readConfig(dir)
  if (!cfg) throw new Error(`pas de ${CONFIG_FILE} ici — lance "Démarrer le projet"`)
  const baseUrl = normalizeBaseUrl(opts.litellmBaseUrl, cfg.baseUrl)
  const masterKey = opts.litellmApiKey ?? process.env.LITELLM_MASTER_KEY ?? process.env.LITELLM_API_KEY ?? ""
  const t = await projectTotals(baseUrl, masterKey || cfg.key, cfg.key)
  const lines = [
    `Dépenses — ${cfg.keyAlias ?? ""} (${cfg.key})`,
    `Coût : ${t.spend.toFixed(6)} $ · Tokens : ${t.total} (in ${t.prompt} / out ${t.completion}) · ${t.requests} req`,
    `Par modèle :`,
  ]
  for (const [m, v] of Object.entries(t.perModel).sort((a, b) => b[1].spend - a[1].spend)) {
    lines.push(`- ${m} : ${v.spend.toFixed(6)} $ · ${v.tokens} tok · ${v.req} req`)
  }
  return lines.join("\n")
}

async function addCheckpoint(dir: string, opts: any, name?: string): Promise<string> {
  const cfg = readConfig(dir)
  if (!cfg) throw new Error(`pas de ${CONFIG_FILE} ici — lance "Démarrer le projet"`)
  const baseUrl = normalizeBaseUrl(opts.litellmBaseUrl, cfg.baseUrl)
  const masterKey = opts.litellmApiKey ?? process.env.LITELLM_MASTER_KEY ?? process.env.LITELLM_API_KEY ?? ""
  const t = await projectTotals(baseUrl, masterKey || cfg.key, cfg.key)
  const cp: Checkpoint = {
    name: name?.trim() || `cp-${cfg.checkpoints.length + 1}`,
    at: new Date().toISOString(),
    spend: t.spend,
    prompt: t.prompt,
    completion: t.completion,
  }
  cfg.checkpoints.push(cp)
  writeConfig(dir, cfg)
  return `Checkpoint "${cp.name}" — ${t.total} tok, ${t.spend.toFixed(6)} $`
}

function deleteCheckpoints(dir: string): string {
  const cfg = readConfig(dir)
  if (!cfg) throw new Error(`pas de ${CONFIG_FILE} ici`)
  const n = cfg.checkpoints.length
  cfg.checkpoints = []
  writeConfig(dir, cfg)
  return `${n} checkpoint(s) supprimé(s)`
}

export default Plugin.define({
  id: "opencode-project-litellm.tui",
  setup(context: any) {
    const dir: string = context.location?.directory ?? context.data?.location?.default()?.directory ?? process.cwd()
    const opts = asRecord(context.options)

    const alert = (title: string, message: string) => context.ui.dialog.alert({ title, message })

    const run = async (value: string, arg?: string) => {
      try {
        if (value === "start") alert("/projet-litellm", await startProjet(dir, opts, arg))
        else if (value === "cout") alert("/projet-litellm", await coutProjet(dir, opts))
        else if (value === "checkpoint") {
          // nom en argument slash, sinon demandé dans une popup
          let name = arg?.trim()
          if (!name) name = (await context.ui.dialog.prompt({ title: "Nom du checkpoint", placeholder: "cp-1" }))?.trim()
          alert("/projet-litellm", await addCheckpoint(dir, opts, name))
        } else if (value === "clear") alert("/projet-litellm", deleteCheckpoints(dir))
      } catch (err) {
        alert("/projet-litellm", `Erreur : ${err instanceof Error ? err.message : String(err)}`)
      }
    }

    // Menu unique /projet-litellm
    context.keymap.layer(() => ({
      mode: "global",
      commands: [
        {
          id: "litellm-projet.menu",
          title: "Projet LiteLLM (menu)",
          group: "LiteLLM Projet",
          palette: true,
          slash: { name: "projet-litellm", arguments: true },
          run: async (input?: string) => {
            const choice = await context.ui.dialog.select({
              title: "Projet LiteLLM",
              options: [
                { title: "Démarrer le projet", value: "start", description: `clé dédiée + ${CONFIG_FILE}` },
                { title: "Dépenses du projet", value: "cout", description: "spend, tokens, par modèle" },
                { title: "Checkpoint", value: "checkpoint", description: "snapshot coût (nom en argument)" },
                { title: "Supprimer les checkpoints", value: "clear", description: "tout vider" },
              ],
            })
            if (choice) await run(choice, input)
          },
        },
      ],
    }))

    // Sidebar (colonne de droite, en PLUS du contenu existant) : coût du PROJET
    // (depuis LiteLLM) + intervalles entre checkpoints. Mise à jour auto.
    const [tick, setTick] = createSignal(0)
    const [totals, setTotals] = createSignal<{ spend: number; prompt: number; completion: number; total: number } | null>(null)
    context.data.listen(() => setTick((t) => t + 1))

    const refreshTotals = async () => {
      const cfg = readConfig(dir)
      if (!cfg) return
      const baseUrl = normalizeBaseUrl(opts.litellmBaseUrl, cfg.baseUrl)
      const masterKey = opts.litellmApiKey ?? process.env.LITELLM_MASTER_KEY ?? process.env.LITELLM_API_KEY ?? ""
      try {
        setTotals(await projectTotals(baseUrl, masterKey || cfg.key, cfg.key))
      } catch {}
    }
    void refreshTotals()
    const timer = setInterval(() => void refreshTotals(), 5000)
    if (typeof timer.unref === "function") timer.unref()

    context.ui.slot({
      append: "sidebar.content",
      render: (props: any) => {
        const lines = createMemo(() => {
          tick()
          const t = totals()
          const c = readConfig(dir) // relu à chaque recompute (totals change toutes les 5 s)
          if (!c || !t) return [] as string[]
          const out: string[] = [`projet : ${t.prompt} in / ${t.completion} out — ${t.spend.toFixed(2)} $`]
          let prev = { name: "start", spend: 0, prompt: 0, completion: 0 }
          for (const cp of c.checkpoints) {
            out.push(`${prev.name}->${cp.name} : ${cp.prompt - prev.prompt} in / ${cp.completion - prev.completion} out — ${(cp.spend - prev.spend).toFixed(2)} $`)
            prev = cp
          }
          out.push(`${prev.name}->now : ${t.prompt - prev.prompt} in / ${t.completion - prev.completion} out — ${(t.spend - prev.spend).toFixed(2)} $`)
          return out
        })
        return (
          <Show when={readConfig(dir) !== null && totals() !== null}>
            <text fg="cyan" bold>
              LiteLLM — coût projet
            </text>
            <For each={lines()}>
              {(l: string) => <text>{l}</text>}
            </For>
          </Show>
        )
      },
    })
  },
})
