# opencode-project-litellm

Plugin OpenCode v2 qui gère des **projets LiteLLM par dossier** : une clé LLM
dédiée par projet (fichier `.plugin-opencode-litellm`), l'injection des modèles LiteLLM dans
OpenCode (coûts $/tok et fenêtre de contexte inclus) **uniquement pour le
dossier du projet**, et des commandes slash pour initialiser le projet et voir
ses dépenses.

- Partie **serveur** (`index.ts`, export `.`) : injection du provider
  `litellm-projet` quand le dossier courant contient un `.plugin-opencode-litellm`.
- Partie **TUI** (`tui.ts`, export `./tui`) : commandes slash
  `/projet-litellm` (menu : démarrer / dépenses) avec résultat en **popup** (aucun appel LLM), plus coût des réponses en colonne de droite.

## Prérequis

- OpenCode v2 (testé sur v2.0.29)
- Un proxy [LiteLLM](https://litellm.ai) accessible (ex: `http://localhost:4000`)
  et sa **clé master** (ex: `sk-...`)

## Installation

manuellement dans `~/.config/opencode/opencode.json` :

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

### Option B — clone local

```bash
git clone https://github.com/Byllie/opencode-project-litellm.git ~/opencode-project-litellm
```

puis `"package": "/home/ton-user/opencode-project-litellm"` dans `opencode.json`
(chemin absolu, ou relatif — résolu depuis le fichier de config).

### Variante « une commande + deux variables d'env » (zéro secret dans les fichiers)

`opencode plugin env` n'existe pas en v2.5.1 (sous-commandes : list/add/check/update/remove),
mais le plugin retombe sur les variables d'environnement si aucune option n'est passée :

```bash
opencode plugin add github:Byllie/opencode-project-litellm   # puis idem dans cli.json (même entrée, sans options)
export LITELLM_MASTER_KEY="sk-..."        # clé master LiteLLM
export LITELLM_BASE_URL="http://localhost:4000"
```

Config minimale (aucune option, aucun secret dans le fichier) :

```json
{ "plugins": ["github:Byllie/opencode-project-litellm"] }
```

Vérifié : avec seulement `LITELLM_MASTER_KEY` + `LITELLM_BASE_URL`, les 13 modèles
`litellm-projet/*` sont injectés. (Note : la substitution `{env:VAR}` de la doc ne
s'applique pas aux options des plugins — d'où le fallback direct dans le code.)

### Configurer aussi le CLI (commandes slash TUI)

Pour que `/projet-litellm` soit chargé par le CLI, liste aussi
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

### 2. Utiliser le plugin

Dans le dossier de ton projet, lance OpenCode puis :

```
/projet-litellm
```

puis choisis dans le menu : **Démarrer le projet** (clé dédiée + modèles
injectés sous `litellm-projet/<modele>` — uniquement dans ce dossier) ou
**Dépenses du projet** (spend, tokens in/out, détail par modèle).


