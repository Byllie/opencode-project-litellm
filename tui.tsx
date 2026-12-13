/**
 * opencode-project-litellm — partie TUI (`./tui`)
 *
 * - `/projet-litellm` : menu (dialog select) avec les fonctions du plugin :
 *     - "Démarrer le projet" : clé LLM dédiée (tous les modèles) écrite dans
 *       `.plugin-opencode-litellm`
 *     - "Dépenses du projet" : spend + tokens (depuis LiteLLM), détail par modèle
 * - Panneau de droite (`session.panel`) : coût de chaque réponse LLM
 *   (tokens in/out + coût) avec titre de section.
 */

import { Plugin } from "@opencode/plugin/tui"
import { Show, For, createMemo, createSignal } from "solid-js"
import fs from "node:fs"
import path from "node:path"

const CONFIG_FILE = ".plugin-opencode-litellm"
const PANEL_NAME = "litellm-projet.cout"
const FETCH_TIMEOUT_MS = 20000

interface ProjectConfig {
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

function readConfig(dir: string): ProjectConfig | null {
  try {
    const file = path.join(dir, CONFIG_FILE)
    if (!fs.existsSync(file)) return null
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"))
    if (!parsed || typeof parsed.key !== "string" || !parsed.key) return null
    return parsed as ProjectConfig
  } catch {
    return null
  }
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
  fs.writeFileSync(
    path.join(dir, CONFIG_FILE),
    JSON.stringify({ key, keyAlias: alias, baseUrl, createdAt: new Date().toISOString(), models: modelIds }, null, 2) + "\n",
    "utf8",
  )
  return `Projet initialisé — clé ${key} — ${modelIds.length} modèles`
}

async function coutProjet(dir: string, opts: any): Promise<string> {
  const cfg = readConfig(dir)
  if (!cfg) throw new Error(`pas de ${CONFIG_FILE} ici — lance "Démarrer le projet"`)
  const baseUrl = normalizeBaseUrl(opts.litellmBaseUrl, cfg.baseUrl)
  const masterKey = opts.litellmApiKey ?? process.env.LITELLM_MASTER_KEY ?? process.env.LITELLM_API_KEY ?? ""
  const authKey = masterKey || cfg.key

  const info = await litellmFetch(baseUrl, authKey, `/key/info?key=${encodeURIComponent(cfg.key)}`)
  const ki = asRecord(info.info)
  const spend = typeof ki.spend === "number" ? ki.spend : 0

  let requests = 0, sumSpend = 0, prompt = 0, completion = 0, total = 0
  const perModel: Record<string, { spend: number; tokens: number; req: number }> = {}
  try {
    const logs = await litellmFetch(baseUrl, authKey, `/spend/logs?api_key=${encodeURIComponent(cfg.key)}`)
    for (const row of Array.isArray(logs) ? logs : []) {
      const r = asRecord(row)
      requests++
      if (typeof r.spend === "number") sumSpend += r.spend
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

  const lines = [
    `Dépenses — ${cfg.keyAlias ?? ""} (${cfg.key})`,
    `Coût : ${(sumSpend > 0 ? sumSpend : spend).toFixed(6)} $ · Tokens : ${total} (in ${prompt} / out ${completion}) · ${requests} req`,
    `Par modèle :`,
  ]
  for (const [m, v] of Object.entries(perModel).sort((a, b) => b[1].spend - a[1].spend)) {
    lines.push(`- ${m} : ${v.spend.toFixed(6)} $ · ${v.tokens} tok · ${v.req} req`)
  }
  return lines.join("\n")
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
        else if (value === "panel") context.ui.panel.open(PANEL_NAME)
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
              ],
            })
            if (choice) await run(choice, input)
          },
        },
      ],
    }))

    // Colonne de droite (session.panel) : après chaque réponse LLM, tokens in/out + coût.
    // Le panneau s'ouvre automatiquement à la création d'une session (pas de commande).
    const [tick, setTick] = createSignal(0)
    context.data.listen(() => setTick((t) => t + 1))

    context.ui.slot({
      append: "session.panel",
      render: (panel: any) => {
        const last = createMemo(() => {
          tick()
          const list = context.data.session.message.list(panel.sessionID) ?? []
          for (let i = list.length - 1; i >= 0; i--) {
            const m = list[i]
            if (m.type === "assistant" && (m.tokens || m.cost != null)) return m
          }
          return undefined
        })
        const total = createMemo(() => {
          tick()
          const list = context.data.session.message.list(panel.sessionID) ?? []
          let c = 0, i = 0, o = 0
          for (const m of list) {
            if (m.type !== "assistant") continue
            if (typeof m.cost === "number") c += m.cost
            i += m.tokens?.input ?? 0
            o += m.tokens?.output ?? 0
          }
          return { c, i, o }
        })
        return (
          <Show when={panel.name === PANEL_NAME && readConfig(dir) !== null}>
            <text fg="cyan" bold>
              LiteLLM — coût
            </text>
            <Show when={last()}>
              {(m: any) => (
                <text>
                  réponse : in {m().tokens?.input ?? 0} / out {m().tokens?.output ?? 0} tok —{" "}
                  {typeof m().cost === "number" ? m().cost.toFixed(6) : "0"} $
                </text>
              )}
            </Show>
            <text>
              session : in {total().i} / out {total().o} tok — {total().c.toFixed(6)} $
            </text>
          </Show>
        )
      },
    })

    // Ouverture automatique du panneau à droite dès qu'une session démarre dans un projet
    context.data.on("session.created", () => {
      if (readConfig(dir)) context.ui.panel.open(PANEL_NAME)
    })
  },
})
