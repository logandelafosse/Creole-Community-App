#!/usr/bin/env bash
# Converts a Playwright webm to an MP4 that plays everywhere (H.264, yuv420p,
# faststart), stepping the quality down until it fits under a size limit.
# Usage: encode.sh <in.webm> <out.mp4> [maxBytes]   (default 15 MB)
set -euo pipefail
in=$1
out=$2
max=${3:-15000000}
size=0
for setting in "26 780" "30 780" "30 540" "34 540"; do
  read -r crf width <<<"$setting"
  ffmpeg -nostdin -hide_banner -loglevel error -y -i "$in" \
    -vf "fps=30,scale=${width}:-2:flags=lanczos" \
    -c:v libx264 -preset slow -crf "$crf" -profile:v high -pix_fmt yuv420p \
    -movflags +faststart -an "$out"
  size=$(stat -c %s "$out")
  echo "$out: crf $crf, width $width, $size bytes"
  if [ "$size" -le "$max" ]; then
    exit 0
  fi
done
echo "::warning title=Preview video::$out is $size bytes, over $max"
