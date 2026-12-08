# Amélioration automatique du code (Solocial)

Une tâche du catalogue (`tasks.json`) est confiée à Claude (`claude-sonnet-5-5`, effort `medium`), puis si `npm test` passe, le résultat est commité sur `main` (sans push).

Options : `--list` (catalogue et état), `--dry` (tâche prévue), `--task <id>` (une tâche précise), `--reset` (retour à la première), `--issues` (corriger la plus ancienne issue `source:auto-improve`), `--issue <n>`.

Garde-fous : arbre git propre et branche `main` exigés ; fichiers protégés (voir `config.json` : `.env*`, `.secret`, `data/`, `schema.sql`, `package.json`…) ; 400 lignes et 25 fichiers au plus ; vérifications (`npm test`), sinon retour arrière complet ; audits (`scope: report`) en lecture seule.

État et journaux : `.auto-improve/` (ignoré par git).
