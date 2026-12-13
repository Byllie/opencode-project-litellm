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

/** Logs du projet depuis LiteLLM (une requête), puis agrégats cumulatifs. */
async function projectLogs(baseUrl: string, authKey: string, key: string) {
  const logs = await litellmFetch(baseUrl, authKey, `/spend/logs?api_key=${encodeURIComponent(key)}`)
  return (Array.isArray(logs) ? logs : []).map(asRecord)
}

/** Parse un timestamp LiteLLM ("2026-12-13 14:45:11.419", UTC) ou ISO en ms. */
function toMs(v: string): number {
  if (!v) return NaN
  let s = v.includes("T") ? v : v.replace(" ", "T")
  // LiteLLM renvoie de l'UTC sans suffixe : on le force pour éviter une lecture en heure locale.
  if (!/(Z|[+-]\d{2}:?\d{2})$/.test(s)) s += "Z"
  return Date.parse(s)
}

function aggregate(rows: Record<string, unknown>[], upTo?: string) {
  let spend = 0, prompt = 0, completion = 0, total = 0, requests = 0
  const perModel: Record<string, { spend: number; tokens: number; req: number }> = {}
  const upToMs = upTo ? toMs(upTo) : NaN
  for (const r of rows) {
    const st = typeof r.startTime === "string" ? r.startTime : ""
    const stMs = toMs(st)
    // Filtre sur la date du checkpoint : on compare des ms, pas des chaînes
    // (le format LiteLLM "YYYY-MM-DD HH:MM:SS" n'est pas comparable en texte à un ISO "...T...Z").
    if (!isNaN(upToMs) && !isNaN(stMs) && stMs > upToMs) continue
    requests++
    if (typeof r.spend === "number") spend += r.spend
    if (typeof r.prompt_tokens === "number") prompt += r.prompt_tokens
    if (typeof r.completion_tokens === "number") completion += r.completion_tokens
    if (typeof r.total_tokens === "number") total += r.total_tokens
    const g = typeof r.model_group === "string" ? r.model_group : "?"
    perModel[g] = perModel[g] ?? { spend: 0, tokens: 0, req: 0 }
    if (typeof r.spend === "number") perModel[g].spend += r.spend
    if (typeof r.total_tokens === "number") perModel[g].tokens += r.total_tokens
    perModel[g].req++
  }
  return { spend, prompt, completion, total, requests, perModel }
}

/** Totaux actuels du projet depuis LiteLLM. */
async function projectTotals(baseUrl: string, authKey: string, key: string) {
  const info = await litellmFetch(baseUrl, authKey, `/key/info?key=${encodeURIComponent(key)}`)
  const ki = asRecord(info.info)
  const keySpend = typeof ki.spend === "number" ? ki.spend : 0
  const logs = await projectLogs(baseUrl, authKey, key).catch(() => [])
  const agg = aggregate(logs)
  return { ...agg, spend: agg.spend > 0 ? agg.spend : keySpend }
}

async function startProjet(dir: string, opts: any, name?: string): Promise<string> {
  const baseUrl = normalizeBaseUrl(opts.litellmBaseUrl, process.env.LITELLM_BASE_URL ?? "http://localhost:4000")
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
  return `Projet initialisé — ${alias} — ${modelIds.length} modèles`
}

async function coutProjet(dir: string, opts: any): Promise<string> {
  const cfg = readConfig(dir)
  if (!cfg) throw new Error(`pas de ${CONFIG_FILE} ici — lance "Démarrer le projet"`)
  const baseUrl = normalizeBaseUrl(opts.litellmBaseUrl, process.env.LITELLM_BASE_URL ?? cfg.baseUrl)
  const masterKey = opts.litellmApiKey ?? process.env.LITELLM_MASTER_KEY ?? process.env.LITELLM_API_KEY ?? ""
  const t = await projectTotals(baseUrl, masterKey || cfg.key, cfg.key)
  const lines = [
    `Dépenses — ${cfg.keyAlias ?? "projet"}`,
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
  const baseUrl = normalizeBaseUrl(opts.litellmBaseUrl, process.env.LITELLM_BASE_URL ?? cfg.baseUrl)
  const masterKey = opts.litellmApiKey ?? process.env.LITELLM_MASTER_KEY ?? process.env.LITELLM_API_KEY ?? ""
  // On ne stocke que le nom et la date ; le coût est recalculé via l'API.
  const cp: Checkpoint = {
    name: name?.trim() || `cp-${cfg.checkpoints.length + 1}`,
    at: new Date().toISOString(),
  }
  cfg.checkpoints.push(cp)
  writeConfig(dir, cfg)
  return `Checkpoint "${cp.name}" enregistré (${cp.at})`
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
            if (choice) {
              await run(choice, input)
              void refreshTotals()
              setTick((t) => t + 1)
            }
          },
        },
      ],
    }))

    // Sidebar (colonne de droite, en PLUS du contenu existant) : coût du PROJET
    // (depuis LiteLLM) + intervalles entre checkpoints. Mise à jour auto.
    const [tick, setTick] = createSignal(0)
    const [rows, setRows] = createSignal<Record<string, unknown>[] | null>(null)
    const [keySpend, setKeySpend] = createSignal(0)
    context.data.listen(() => setTick((t) => t + 1))
    context.data.on("session.execution.started", () => setTick((t) => t + 1))
    context.data.on("session.execution.succeeded", () => setTick((t) => t + 1))

    // Rafraîchit les totaux depuis LiteLLM UNIQUEMENT sur demande :
    // après un nouveau prompt, après une réponse LLM, ou quand une commande du menu est lancée.
    const refreshTotals = async () => {
      const cfg = readConfig(dir)
      if (!cfg) return
      const baseUrl = normalizeBaseUrl(opts.litellmBaseUrl, process.env.LITELLM_BASE_URL ?? cfg.baseUrl)
      const masterKey = opts.litellmApiKey ?? process.env.LITELLM_MASTER_KEY ?? process.env.LITELLM_API_KEY ?? ""
      try {
        const info = await litellmFetch(baseUrl, masterKey || cfg.key, `/key/info?key=${encodeURIComponent(cfg.key)}`)
        const ki = asRecord(info.info)
        setKeySpend(typeof ki.spend === "number" ? ki.spend : 0)
        setRows(await projectLogs(baseUrl, masterKey || cfg.key, cfg.key))
      } catch {}
    }
    void refreshTotals()
    context.data.on("session.execution.started", () => void refreshTotals())
    context.data.on("session.execution.succeeded", () => void refreshTotals())

    context.ui.slot({
      append: "sidebar.content",
      render: (props: any) => {
        const lines = createMemo(() => {
          tick()
          const logs = rows()
          const c = readConfig(dir) // relu à chaque recompute (rows change toutes les 5 s)
          if (!c || !logs) return [] as string[]
          const now = aggregate(logs)
          const spendNow = now.spend > 0 ? now.spend : keySpend()
          const out: string[] = [`projet : ${now.prompt} in / ${now.completion} out — ${spendNow.toFixed(2)} $`]
          let prev = { name: "start", spend: 0, prompt: 0, completion: 0 }
          for (const cp of c.checkpoints) {
            const at = aggregate(logs, cp.at) // cumul recalculé depuis l'API à la date du checkpoint
            out.push(`${prev.name}->${cp.name} : ${at.prompt - prev.prompt} in / ${at.completion - prev.completion} out — ${(at.spend - prev.spend).toFixed(2)} $`)
            prev = { name: cp.name, spend: at.spend, prompt: at.prompt, completion: at.completion }
          }
          out.push(`${prev.name}->now : ${now.prompt - prev.prompt} in / ${now.completion - prev.completion} out — ${(spendNow - prev.spend).toFixed(2)} $`)
          return out
        })
        return (
          <Show when={readConfig(dir) !== null && rows() !== null}>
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
