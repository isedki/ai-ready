#!/bin/bash
# Installe la mise à jour quotidienne de la base documentaire (launchd, macOS) : chaque jour à 7h05,
# ou au réveil du Mac s'il dormait à cette heure. Désinstaller : launchctl bootout gui/$(id -u)/ma.copilote.quotidien
set -e
DIR="$(cd "$(dirname "$0")/.." && pwd)"
AGENTS="$HOME/Library/LaunchAgents"; mkdir -p "$AGENTS"
PATH_NODE="$(dirname "$(command -v node)"):/usr/bin:/bin:/usr/sbin:/sbin"
cat > "$AGENTS/ma.copilote.quotidien.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>ma.copilote.quotidien</string>
  <key>ProgramArguments</key><array><string>/bin/bash</string><string>$DIR/scripts/copilote-quotidien.sh</string></array>
  <key>EnvironmentVariables</key><dict><key>PATH</key><string>$PATH_NODE</string></dict>
  <key>StartCalendarInterval</key><dict><key>Hour</key><integer>7</integer><key>Minute</key><integer>5</integer></dict>
  <key>StandardOutPath</key><string>$HOME/.copilote-quotidien.launchd.log</string>
  <key>StandardErrorPath</key><string>$HOME/.copilote-quotidien.launchd.log</string>
</dict></plist>
PLIST
launchctl bootout "gui/$(id -u)/ma.copilote.quotidien" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$AGENTS/ma.copilote.quotidien.plist"
echo "Installé : chaque jour à 7h05. Premier passage maintenant :"
/bin/bash "$DIR/scripts/copilote-quotidien.sh"
