#!/usr/bin/env bash
# Un seul script pour le Mac. Usage :
#   bash scripts/mac.sh langgraph   étape 0 du guide : récupère langgraph/, installe, lance les tests
#   bash scripts/mac.sh demo        démo commentée : un graphe qui trie 3 mails, case par case
#   bash scripts/mac.sh studio      ouvre le graphe de la démo dans LangGraph Studio (navigateur)
#   bash scripts/mac.sh copilote    met la base documentaire à jour et la publie (comme la tâche de 7h05)
#   bash scripts/mac.sh etat        dit ce qui est installé et à jour, sans rien changer
# Chaque commande écrit son résultat dans ~/.phenix-mac.log et finit par une ligne OK ou ECHEC.
# Elle ne change jamais la branche en cours et ne touche pas aux fichiers déjà modifiés à la main.
set -uo pipefail

BRANCHE_CODE="claude/email-raci-matrix-agent-lqdqkz"
RACINE="$(cd "$(dirname "$0")/.." && pwd)"
LOG="$HOME/.phenix-mac.log"
cd "$RACINE" || exit 1

dire()  { printf '%s\n' "$*" | tee -a "$LOG"; }
echec() { dire "ECHEC : $*"; exit 1; }
dire "---- $(date '+%d/%m %H:%M') · $1"

# Récupère des dossiers de la branche de code sans changer de branche.
recuperer() {
  git fetch -q origin "$BRANCHE_CODE" || echec "impossible de joindre GitHub (réseau ou VPN ?)"
  for chemin in "$@"; do
    if [ -n "$(git status --porcelain -- "$chemin" 2>/dev/null | grep -v '^??')" ]; then
      echec "$chemin a des modifications locales : je n'y touche pas. Envoie-moi une capture de « git status »."
    fi
    local ref="origin/$BRANCHE_CODE" f
    git ls-tree -r --name-only "$ref" -- "$chemin" | grep -q . || echec "$chemin introuvable sur la branche $BRANCHE_CODE"
    git ls-tree -r --name-only "$ref" -- "$chemin" | while IFS= read -r f; do
      if [ -f "$f" ] && ! git cat-file -e "$(git hash-object "$f")" 2>/dev/null; then
        # contenu qui n'existe dans aucune version publiée : c'est une modification faite sur ce Mac
        [ "$(git hash-object "$f")" = "$(git rev-parse "$ref:$f")" ] || { dire "Gardé tel quel (modifié sur ce Mac) : $f"; continue; }
      fi
      mkdir -p "$(dirname "$f")" && git show "$ref:$f" > "$f"
    done
  done
}

python_ok() {
  for p in python3.13 python3.12 python3.11 python3; do
    if command -v "$p" >/dev/null && "$p" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 10) else 1)'; then
      echo "$p"; return 0
    fi
  done
  return 1
}

case "${1:-}" in
  langgraph)
    recuperer langgraph scripts/mac.sh
    PY="$(python_ok)" || echec "il faut Python 3.10 ou plus récent : brew install python@3.12"
    cd langgraph
    [ -d .venv ] || "$PY" -m venv .venv || echec "création de l'environnement Python"
    .venv/bin/pip install -q --upgrade pip >/dev/null 2>&1
    .venv/bin/pip install -q -r requirements.txt >>"$LOG" 2>&1 || echec "installation des paquets (détail dans $LOG)"
    if .venv/bin/python -m pytest -q >>"$LOG" 2>&1; then
      dire "OK : langgraph installé, $(tail -1 "$LOG" | tr -d '=')"
      dire "Suite : ouvrir langgraph/GUIDE.md, étape 1."
    else
      tail -15 "$LOG"; echec "des tests échouent (détail ci-dessus et dans $LOG)"
    fi
    ;;
  demo)
    recuperer langgraph scripts/mac.sh
    [ -x langgraph/.venv/bin/python ] || echec "lance d'abord : bash scripts/mac.sh langgraph"
    (cd langgraph && .venv/bin/python demo_triage.py) || echec "la démo a planté"
    dire "OK : démo terminée. Le code est dans langgraph/demo_triage.py"
    ;;
  studio)
    recuperer langgraph scripts/mac.sh
    [ -x langgraph/.venv/bin/python ] || echec "lance d'abord : bash scripts/mac.sh langgraph"
    cd langgraph
    [ -x .venv/bin/langgraph ] || .venv/bin/pip install -q "langgraph-cli[inmem]" >>"$LOG" 2>&1 || echec "installation de LangGraph Studio (détail dans $LOG)"
    dire "Studio démarre. Ouvre le lien « Studio UI » affiché ci-dessous. Pour arrêter : Ctrl+C."
    dire "Aucune trace n'est envoyée à LangSmith (LANGSMITH_TRACING=false)."
    LANGSMITH_TRACING=false .venv/bin/langgraph dev
    ;;
  copilote)
    [ -f scripts/copilote-quotidien.sh ] || echec "scripts/copilote-quotidien.sh absent"
    bash scripts/copilote-quotidien.sh >>"$LOG" 2>&1 && dire "OK : base mise à jour et publiée" || echec "mise à jour de la base (détail dans $LOG)"
    ;;
  etat)
    dire "Branche : $(git branch --show-current)"
    [ -d langgraph/.venv ] && dire "langgraph : installé" || dire "langgraph : pas installé (bash scripts/mac.sh langgraph)"
    [ -f data/copilote.sqlite ] && dire "base documentaire : $(du -h data/copilote.sqlite | cut -f1), modifiée le $(date -r data/copilote.sqlite '+%d/%m %H:%M')" || dire "base documentaire : absente"
    launchctl list 2>/dev/null | grep -q ma.copilote.quotidien && dire "publication de 7h05 : active" || dire "publication de 7h05 : inactive"
    dire "OK"
    ;;
  *)
    sed -n 2,7p "$0"; exit 1 ;;
esac
