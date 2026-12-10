# opencode-project-litellm

Plugin OpenCode v2 qui gère des **projets LiteLLM par dossier** : une clé LLM
dédiée par projet (fichier `.project`), l'injection des modèles LiteLLM dans
OpenCode (coûts $/tok et fenêtre de contexte inclus) **uniquement pour le
dossier du projet**, et des commandes slash pour initialiser le projet et voir
ses dépenses.

- Partie **serveur** (`index.ts`, export `.`) : injection du provider
  `litellm-projet` quand le dossier courant contient un `.project`.
- Partie **TUI** (`tui.ts`, export `./tui`) : commandes slash
  `/start-projet` et `/cout-projet` avec résultat en **popup** (aucun appel LLM).

## Prérequis

- OpenCode v2 (testé sur v2.0.29)
- Un proxy [LiteLLM](https://litellm.ai) accessible (ex: `http://localhost:4000`)
  et sa **clé master** (ex: `sk-...`)

## Installation

Trois façons d'installer, au choix. Dans tous les cas, passe les options
`litellmApiKey` (clé master LiteLLM) et `litellmBaseUrl` (URL du proxy).

### Option A — depuis GitHub (recommandé, pas besoin de npm)

OpenCode installe directement depuis un dépôt git :

```bash
opencode plugin add github:Byllie/opencode-project-litellm
```

ou manuellement dans `~/.config/opencode/opencode.json` :

```json
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "github:Byllie/opencode-project-litellm",
      "options": {
        "litellmApiKey": "sk-ta-cle-master-litellm",
        "litellmBaseUrl": "http://localhost:4000"
      }
    }
  ]
}
```

### Option B — package npm

Si le package est publié sur npm (nom `opencode-project-litellm`) :

```bash
opencode plugin add opencode-project-litellm
```

ou `"package": "opencode-project-litellm"` (ou avec version, ex
`opencode-project-litellm@1.0.0`) dans `opencode.json`. Le plugin ne dépend
d'aucun package externe : OpenCode résout `@opencode/plugin` et
`@opencode/plugin/tui` au runtime, donc **aucun `npm install` local n'est
nécessaire** (opencode télécharge le package tout seul, comme avec npx).

### Option C — clone local

```bash
git clone https://github.com/Byllie/opencode-project-litellm.git ~/opencode-project-litellm
```

puis `"package": "/home/ton-user/opencode-project-litellm"` dans `opencode.json`
(chemin absolu, ou relatif — résolu depuis le fichier de config).

### Configurer aussi le CLI (commandes slash TUI)

Pour que `/start-projet` et `/cout-projet` soient chargés par le CLI, liste aussi
le package dans `~/.config/opencode/cli.json` (même entrée `plugins`, avec le
même `package` que dans `opencode.json`) :

```json
{
  "plugins": [
    {
      "package": "github:Byllie/opencode-project-litellm",
      "options": {
        "litellmApiKey": "sk-ta-cle-master-litellm",
        "litellmBaseUrl": "http://localhost:4000"
      }
    }
  ]
}
```

> Pour un clone local, le dossier doit être un répertoire : son `package.json`
> expose `.` (partie serveur, `index.ts`) et `./tui` (partie TUI, `tui.ts`).
> Testé sur OpenCode v2.5.1.

### 2. Initialiser un projet

Dans le dossier de ton projet, lance OpenCode puis la commande slash :

```
/start-projet [nom-du-projet]
```

Cela :

1. récupère tous les modèles du proxy (`GET /v1/models`),
2. génère une **clé LLM dédiée** via `POST /key/generate` (tous les modèles),
3. écrit le fichier `.project` dans le dossier courant (clé, alias, modèles),
4. réinjecte immédiatement le provider `litellm-projet` dans OpenCode.

Les modèles apparaissent alors dans la liste des modèles sous
`litellm-projet/<modele>` — **uniquement dans ce dossier**.

### 3. Voir les dépenses du projet

```
/cout-projet
```

Popup avec, récupéré depuis LiteLLM (`GET /key/info` + `GET /spend/logs`) :
coût en $, **nombre de tokens** (total / prompt / completion), requêtes
journalisées, détail par modèle, budget max.

## Réinjection automatique

À chaque relance d'opencode dans un dossier contenant un `.project`, la clé et
les modèles sont réinjectés automatiquement (au démarrage, sur les événements
`session.created` / `provider.updated`, et par surveillance du fichier
`.project` toutes les 2 s).

## Fichier `.project`

```json
{
  "key": "sk-...",
  "keyAlias": "projet-...",
  "baseUrl": "http://localhost:4000",
  "createdAt": "...",
  "models": ["..."]
}
```

> Ne committez jamais `.project` : il contient une clé API live. Le dépôt inclut
> un `.gitignore` qui l'exclut.

## Détails d'injection des modèles

Pour chaque modèle LiteLLM (`GET /v1/models` + `GET /model/info`) :

- `cost.input` / `cost.output` / `cost.cache.read` / `cost.cache.write` :
  convertis de $/token (LiteLLM) en **$ par million de tokens** (unité OpenCode) ;
- `limit.context` / `limit.output` : fenêtre de contexte et sortie max ;
- `capabilities` (tools, modalités), `tool_call`, `reasoning`, `attachment`.

## Développement

```bash
node --experimental-strip-types -e "await import('./index.ts')"  # vérif syntaxe
```

Fichiers : `index.ts` (serveur), `tui.ts` (TUI), `package.json`,
`.gitignore`. Aucune dépendance externe requise (OpenCode résout
`@opencode/plugin` et `@opencode/plugin/tui` au runtime).
