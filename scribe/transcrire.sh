#!/bin/zsh
# Transcription locale (whisper.cpp) d'un enregistrement de réunion. Rien ne sort du Mac.
# Usage : scribe/transcrire.sh <fichier audio ou vidéo> [fr|ar|auto|double]
# « double » (défaut) : une passe en français et une en arabe ; chaque passe traduit ce qui n'est pas dans sa langue,
# on garde pour chaque segment la version dans sa langue d'origine (fusion faite ensuite par Claude, avec les horodatages .srt).
set -euo pipefail
IN="$1"; LANGUE="${2:-double}"
if [[ "$LANGUE" == double ]]; then "$0" "$IN" fr && "$0" "$IN" ar; exit; fi
ICI="${0:A:h}"
MODELE="${WHISPER_MODELE:-$HOME/Pilote-Billing/Modèles-IA/ggml-large-v3-q5_0.bin}"
SORTIE="${IN:r}.transcription-$LANGUE"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
ffmpeg -loglevel error -y -i "$IN" -ar 16000 -ac 1 -c:a pcm_s16le "$TMP/audio.wav"
DEBUT=$(date +%s)
whisper-cli -m "$MODELE" -l "$LANGUE" -t 8 --prompt "$(cat "$ICI/glossaire.txt")" \
  -otxt -osrt -of "$SORTIE" "$TMP/audio.wav" > "$TMP/log.txt" 2>&1 || { cat "$TMP/log.txt"; exit 1; }
DUREE_AUDIO=$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$TMP/audio.wav")
echo "Transcription : $SORTIE.txt (et .srt) · audio ${DUREE_AUDIO%.*} s · calcul $(( $(date +%s) - DEBUT )) s"
