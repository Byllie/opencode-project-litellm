/**
 * opencode-project-litellm — partie serveur
 *
 * Si le dossier courant contient un fichier `.project` (créé par la commande
 * slash `/start-projet` de la partie TUI), injecte un provider `litellm-projet`
 * dans OpenCode (uniquement pour ce dossier) avec tous les modèles LiteLLM,
 * leur coût (converti en $ par million de tokens, unité OpenCode) et leur
 * fenêtre de contexte. La clé du projet est utilisée comme apiKey.
 *
 * La réinjection est faite à chaque lancement (setup) et sur les événements
 * `session.created` / `provider.updated`, ainsi que quand la partie TUI
 * appelle `provider.reload()` après `/start-projet`.
 *
 * Paramètres globaux (opencode.json) :
 *   ["<chemin-du-plugin>", { "litellmApiKey": "sk-...", "litellmBaseUrl": "http://localhost:4000" }]
 */

import fs from "node:fs"
import path from "node:path"

const PROJECT_FILE = ".project"
const PROVIDER_ID = "litellm-projet"
const PROVIDER_PACKAGE = "@opencode/ai/providers/openai-compatible"
// OpenCode exprime `cost` en USD par million de tokens ; LiteLLM en USD par token.
const PER_TOKEN_TO_PER_MILLION = 1e6
const FETCH_TIMEOUT_MS = 20000

interface ProjectFile {
  key: string
  keyAlias: string
  baseUrl: string
  createdAt: string
  models: string[]
}

interface PluginOptions {
  litellmApiKey?: string
  litellmBaseUrl?: string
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

export function readProject(dir: string): ProjectFile | null {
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

async function litellmFetch(
  baseUrl: string,
  apiKey: string,
  route: string,
): Promise<any> {
  const res = await fetch(`${baseUrl}${route}`, {
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  })
  const text = await res.text()
  if (!res.ok) throw new Error(`LiteLLM ${route} -> HTTP ${res.status}: ${text.slice(0, 300)}`)
  return text ? JSON.parse(text) : {}
}

interface DiscoveredModel {
  id: string
  maxInputTokens?: number
  maxOutputTokens?: number
  mode?: string
  inputCostPerToken?: number
  outputCostPerToken?: number
  cacheReadCostPerToken?: number
  cacheWriteCostPerToken?: number
  supportsFunctionCalling?: boolean
  supportsVision?: boolean
  supportsReasoning?: boolean
  supportsPdfInput?: boolean
  supportsAudioInput?: boolean
}

/** Fusionne /v1/models et /model/info en une liste de modèles "chat". */
async function discoverModels(baseUrl: string, apiKey: string): Promise<DiscoveredModel[]> {
  const [modelsRes, infoRes] = await Promise.all([
    litellmFetch(baseUrl, apiKey, "/v1/models"),
    litellmFetch(baseUrl, apiKey, "/model/info").catch(() => ({ data: [] })),
  ])
  const infoByName = new Map<string, Record<string, unknown>>()
  for (const entry of asRecord(infoRes).data ?? []) {
    if (!entry || typeof entry !== "object") continue
    const rec = entry as Record<string, unknown>
    const name = typeof rec.model_name === "string" ? rec.model_name : undefined
    if (name) infoByName.set(name, asRecord(rec.model_info))
  }

  const out: DiscoveredModel[] = []
  const seen = new Set<string>()
  for (const raw of asRecord(modelsRes).data ?? []) {
    const m = asRecord(raw)
    const id = typeof m.id === "string" ? m.id : undefined
    if (!id || seen.has(id)) continue
    seen.add(id)
    const mode = typeof m.mode === "string" ? m.mode : undefined
    if (mode && mode !== "chat") continue
    const info = infoByName.get(id) ?? {}
    const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined)
    const bool = (v: unknown) => (typeof v === "boolean" ? v : undefined)
    out.push({
      id,
      maxInputTokens: num(m.max_input_tokens) ?? num(m.max_tokens) ?? num(info.max_input_tokens) ?? num(info.max_tokens),
      maxOutputTokens: num(m.max_output_tokens) ?? num(info.max_output_tokens),
      mode,
      inputCostPerToken: num(info.input_cost_per_token),
      outputCostPerToken: num(info.output_cost_per_token),
      cacheReadCostPerToken: num(info.cache_read_input_token_cost),
      cacheWriteCostPerToken: num(info.cache_creation_input_token_cost),
      supportsFunctionCalling: bool(info.supports_function_calling),
      supportsVision: bool(info.supports_vision),
      supportsReasoning: bool(info.supports_reasoning),
      supportsPdfInput: bool(info.supports_pdf_input),
      supportsAudioInput: bool(info.supports_audio_input),
    })
  }
  return out
}

/** Construit un Model.Info OpenCode (coût $/M tokens, fenêtre de contexte, capacités). */
function toModelInfo(providerID: string, model: DiscoveredModel) {
  const input: string[] = ["text"]
  if (model.supportsVision) input.push("image")
  if (model.supportsPdfInput) input.push("pdf")
  if (model.supportsAudioInput) input.push("audio")

  const cost: Record<string, unknown>[] = []
  if (model.inputCostPerToken != null || model.outputCostPerToken != null) {
    cost.push({
      input: (model.inputCostPerToken ?? 0) * PER_TOKEN_TO_PER_MILLION,
      output: (model.outputCostPerToken ?? 0) * PER_TOKEN_TO_PER_MILLION,
      cache: {
        read: (model.cacheReadCostPerToken ?? 0) * PER_TOKEN_TO_PER_MILLION,
        write: (model.cacheWriteCostPerToken ?? 0) * PER_TOKEN_TO_PER_MILLION,
      },
    })
  }

  return {
    id: model.id,
    modelID: model.id,
    providerID,
    name: model.id,
    status: "active",
    enabled: true,
    limit: {
      context: model.maxInputTokens ?? 0,
      output: model.maxOutputTokens ?? 0,
    },
    capabilities: {
      tools: model.supportsFunctionCalling ?? true,
      input,
      output: ["text"],
    },
    // alias historique lu par certaines versions d'OpenCode
    modalities: { input, output: ["text"] },
    tool_call: model.supportsFunctionCalling ?? true,
    reasoning: model.supportsReasoning ?? false,
    attachment: model.supportsVision ?? false,
    cost,
    variants: [],
    time: { released: 0 },
  }
}

export default {
  id: "opencode-project-litellm",
  async setup(context: any) {
    const dir: string = context.location?.directory ?? process.cwd()
    const options: PluginOptions = asRecord(context.options)

    // Cache des modèles injectés ; le transform (réappliqué à chaque
    // provider.reload()) ne fait que lire ce cache.
    let modelsCache: any[] | null = null
    let projectKey: string | null = null

    const refresh = async (): Promise<void> => {
      const project = readProject(dir)
      if (!project) {
        modelsCache = null
        projectKey = null
        return
      }
      const baseUrl = normalizeBaseUrl(options.litellmBaseUrl, project.baseUrl || "http://localhost:4000")
      const masterKey = options.litellmApiKey ?? process.env.LITELLM_MASTER_KEY ?? process.env.LITELLM_API_KEY ?? ""
      const apiKey = masterKey || project.key
      try {
        const discovered = await discoverModels(baseUrl, apiKey)
        modelsCache = discovered.map((m) => toModelInfo(PROVIDER_ID, m))
        projectKey = project.key
      } catch {
        // garde le cache précédent en cas d'échec réseau
      }
    }

    // Un seul transform enregistré : réappliqué à chaque reload des providers.
    await context.provider.transform((editor: any) => {
      const project = readProject(dir)
      if (!project || !modelsCache || modelsCache.length === 0) return
      const baseUrl = normalizeBaseUrl(options.litellmBaseUrl, project.baseUrl || "http://localhost:4000")
      if (editor.get(PROVIDER_ID)) {
        editor.update(PROVIDER_ID, (provider: any) => {
          provider.name = "LiteLLM Projet"
          provider.activation = "enabled"
          provider.package = PROVIDER_PACKAGE
          provider.settings = { baseURL: `${baseUrl}/v1`, apiKey: projectKey ?? project.key }
        })
        editor.models.set(PROVIDER_ID, modelsCache)
      } else {
        editor.add({
          info: {
            id: PROVIDER_ID,
            name: "LiteLLM Projet",
            activation: "enabled",
            package: PROVIDER_PACKAGE,
            settings: { baseURL: `${baseUrl}/v1`, apiKey: projectKey ?? project.key },
            headers: {},
          },
          models: modelsCache,
        })
      }
    })

    // Injection initiale si le dossier est déjà un projet, puis réinjection
    // sur les événements (relance d'opencode, reload des providers, session).
    await refresh()
    await context.provider.reload().catch(() => {})

    // Surveille l'apparition/modification du fichier .project (ex: créé par
    // /start-projet dans le TUI) pour réinjecter clé et modèles immédiatement.
    let lastStamp = ""
    try {
      lastStamp = fs.statSync(path.join(dir, PROJECT_FILE)).mtimeMs + ":" + fs.statSync(path.join(dir, PROJECT_FILE)).size
    } catch {
      lastStamp = ""
    }
    const watcher = setInterval(() => {
      let stamp = ""
      try {
        const st = fs.statSync(path.join(dir, PROJECT_FILE))
        stamp = st.mtimeMs + ":" + st.size
      } catch {
        stamp = ""
      }
      if (stamp !== lastStamp) {
        lastStamp = stamp
        void refresh().then(() => context.provider.reload().catch(() => {}))
      }
    }, 2000)
    if (typeof watcher.unref === "function") watcher.unref()

    if (context.event?.subscribe) {
      const controller = new AbortController()
      void (async () => {
        try {
          for await (const event of context.event.subscribe({ signal: controller.signal })) {
            if (event.type === "session.created" || event.type === "provider.updated") {
              await refresh()
              await context.provider.reload().catch(() => {})
            }
          }
        } catch {
          // subscription interrompue (shutdown) : ignorer
        }
      })()
    }
  },
}
