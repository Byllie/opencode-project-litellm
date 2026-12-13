# opencode-project-litellm

Plugin OpenCode v2 qui gère des **projets LiteLLM par dossier** : une clé LLM
dédiée par projet (fichier `.plugin-opencode-litellm`), l'injection des modèles LiteLLM dans
OpenCode (coûts $/tok et fenêtre de contexte inclus) **uniquement pour le
dossier du projet**, et une commande slash pour initialiser le projet, voir
ses dépenses et poser des checkpoints de coût.

- Partie **serveur** (`index.ts`, export `.`) : injection du provider
  `litellm-projet` quand le dossier courant contient un `.plugin-opencode-litellm`.
- Partie **TUI** (`tui.tsx`, export `./tui`) : commande slash
  `/projet-litellm` (menu : démarrer / dépenses / checkpoint / supprimer les
  checkpoints) avec résultat en **popup** (aucun appel LLM), plus coût de la
  session en colonne de droite.

## Prérequis

- OpenCode v2 (testé sur **v2.5.1**)
- `git` installé (nécessaire pour installer un plugin `github:`)
- Un proxy [LiteLLM](https://litellm.ai) accessible (ex: `http://localhost:4000`)
  et sa **clé master** (ex: `sk-...`)

## Installation en une ligne

```bash
opencode plugin add github:Byllie/opencode-project-litellm
```

Puis deux variables d'environnement (aucun secret dans les fichiers de config) :

```bash
export LITELLM_MASTER_KEY="sk-ta-cle-master-litellm"
export LITELLM_BASE_URL="http://localhost:4000"
```

C'est tout : `opencode plugin add` écrit le plugin dans
`~/.config/opencode/opencode.json`, et en v2.5.1 le TUI charge aussi les
plugins de `opencode.json` — **aucun `cli.json` à éditer**, la commande
`/projet-litellm` est disponible directement. Le plugin retombe sur
`LITELLM_MASTER_KEY` / `LITELLM_API_KEY` et `LITELLM_BASE_URL` si aucune option
n'est passée dans la config.

Vérifié sur une machine propre (conteneur debian + opencode v2.5.1) : avec
seulement ces deux variables d'environnement, les 13 modèles
`litellm-projet/*` sont injectés dans un dossier projet.

### Options inline (alternative, sans variables d'env)

Si tu préfères mettre la config dans `~/.config/opencode/opencode.json` :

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

> Note : la substitution `{env:VAR}` de la doc ne s'applique pas aux options
> des plugins en v2.5.1 — d'où le fallback sur les variables d'environnement
> directement dans le code.

### Clone local (développement)

```bash
git clone https://github.com/Byllie/opencode-project-litellm.git ~/opencode-project-litellm
```

puis `"package": "/home/ton-user/opencode-project-litellm"` dans `opencode.json`
(chemin absolu, ou relatif — résolu depuis le fichier de config). Le dossier
doit être un répertoire : son `package.json` expose `.` (partie serveur,
`index.ts`) et `./tui` (partie TUI, `tui.tsx`).

## Utilisation

Dans le dossier de ton projet, lance OpenCode puis :

```
/projet-litellm
```

puis choisis dans le menu :

- **Démarrer le projet** — génère une clé LiteLLM dédiée via l'API, l'enregistre
  dans `.plugin-opencode-litellm` (gitignoré, ne jamais committer) et injecte les
  modèles sous `litellm-projet/<modele>` — uniquement dans ce dossier. Au
  redémarrage d'OpenCode dans ce dossier, la clé et les modèles sont réinjectés
  automatiquement.
- **Dépenses du projet** — spend total, tokens in/out et détail par modèle,
  lus en direct depuis l'API LiteLLM (`/spend/logs`).
- **Checkpoint** — snapshot du coût à un instant donné (`/projet-litellm cp mon-nom`),
  affiché dans la barre de droite avec les intervalles `start->cp`, `cp->now`.
- **Supprimer les checkpoints** — vide tous les checkpoints du projet.

La barre de droite affiche aussi, après chaque réponse LLM, les tokens in/out
et le coût cumulé de la session du projet.
