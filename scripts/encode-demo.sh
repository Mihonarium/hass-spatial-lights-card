#!/usr/bin/env bash
# Turns the masters written by scripts/record-demo.cjs into the files under docs/.
#
#   scripts/encode-demo.sh demo-out            # every <story>-master.mp4 found in demo-out
#   scripts/encode-demo.sh demo-out hero       # one story
#
# Needs ffmpeg and gifski (https://gif.ski). GIFs take every second frame of the 25 fps master
# (12.5 fps, an exact GIF frame delay) and are kept under 5 MB so that image proxies still serve them.
set -euo pipefail

dir=${1:?usage: encode-demo.sh <dir> [story]}
only=${2:-}
gifski=${GIFSKI:-gifski}

# story: GIF width, gifski quality, seconds of crossfade from the last frame back to the first (0 = none)
settings() {
  case $1 in
    hero)   echo "880 90 0.4" ;;
    tour)   echo "720 82 0" ;;
    mobile) echo "390 90 0.4" ;;
    setup)  echo "720 100 0" ;;
    *)      echo "800 85 0" ;;
  esac
}

for master in "$dir"/*-master.mp4; do
  story=$(basename "$master" -master.mp4)
  [ -n "$only" ] && [ "$only" != "$story" ] && continue
  read -r width quality fade <<<"$(settings "$story")"
  width=${GIF_WIDTH:-$width}; quality=${GIF_QUALITY:-$quality}

  # MP4: full size, plays in browsers and on phones.
  ffmpeg -hide_banner -loglevel error -y -i "$master" -c:v libx264 -preset slow -crf 18 -pix_fmt yuv420p \
    -vf "scale=trunc(iw/2)*2:trunc(ih/2)*2" -movflags +faststart "$dir/$story.mp4"

  # GIF frames.
  frames=$(mktemp -d "$dir/$story-frames.XXXX")
  filter="fps=12.5,scale=$width:-1:flags=lanczos"
  if [ "$fade" != "0" ]; then
    seconds=$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$master")
    offset=$(awk -v s="$seconds" -v f="$fade" 'BEGIN { printf "%.3f", s - f }')
    ffmpeg -hide_banner -loglevel error -y -i "$master" -frames:v 1 "$frames/first.png"
    ffmpeg -hide_banner -loglevel error -y -i "$master" -loop 1 -framerate 25 -t 1 -i "$frames/first.png" \
      -filter_complex "[0]fps=25,settb=1/25[m];[1]format=yuv444p,fps=25,settb=1/25[f];[m][f]xfade=transition=fade:duration=$fade:offset=$offset,$filter" \
      "$frames/%05d.png"
    rm "$frames/first.png"
  else
    ffmpeg -hide_banner -loglevel error -y -i "$master" -vf "$filter" "$frames/%05d.png"
  fi
  "$gifski" --quiet --fps 12.5 --quality "$quality" --width "$width" --output "$dir/$story.gif" "$frames"/*.png
  rm -r "$frames"
  printf '%s: %s gif, %s mp4\n' "$story" "$(du -h "$dir/$story.gif" | cut -f1)" "$(du -h "$dir/$story.mp4" | cut -f1)"
done
