#!/bin/bash
# Mise à jour quotidienne de la base documentaire, puis publication pour les agents du cloud.
# Lancé chaque matin par launchd (voir copilote-quotidien-installer.sh) ; aussi à la main.
set -u
cd "$(dirname "$0")/.."
LOG="$HOME/.copilote-quotidien.log"
{
  echo "=== $(date '+%Y-%m-%d %H:%M') ==="
  if grep -q '"copilote:maj"' package.json; then npm run --silent copilote:maj || echo "copilote:maj en échec (la publication continue avec la base actuelle)"; fi
  npm run --silent copilote -- import-kb || echo "import-kb en échec"
  npx --no-install tsx scripts/copilote-publier.ts
} >> "$LOG" 2>&1
tail -n 3 "$LOG"
