#!/usr/bin/env bash
# xclick.sh <skin>... — pause / play pressed with real X input (XTEST, via xdotool) in a virtual
# display, for each WMP skin: the press reaches the app the way a physical mouse's does, which the
# sweep's CDP presses don't. Never touches the desktop. Needs `npm run build` first; run it from the
# repo in the dev shell:
#
#   nix develop --command xvfb-run -a -s "-screen 0 1920x1080x24" tests/sweep/tools/xclick.sh test-skins/wmp/X.wmz …
#
# Test media: test-audio.m4a / test-video.mp4 in $SKINAMP_MEDIA (default: the repo root; recipe in
# tests/sweep/FINDINGS.md). Prints each press's point (page px), the player's states and the
# mousedown points the page saw.
#
# --force-device-scale-factor=1: Xvfb's default DPI makes Chromium scale by ~1.04, so page and X
# coordinates differ. The window's position comes from the X server, not window.screenX.
set -u
cd "$(dirname "$0")/../../.."
MEDIA=${SKINAMP_MEDIA:-$PWD}
TOOLS=$(dirname "$0")
PORT=9334
ev() { node "$TOOLS/cdp-eval.mjs" "$PORT" "$1" 2>/dev/null; }
for skin in "$@"; do
  name=$(basename "$skin")
  prof=$(mktemp -d)
  SKINAMP_LOG=1 npx electron . --ozone-platform=x11 --force-device-scale-factor=1 \
    --use-gl=angle --use-angle=swiftshader --enable-unsafe-swiftshader \
    --remote-debugging-port=$PORT --mute-audio --user-data-dir="$prof" "--skin=$skin" --autoplay \
    "$MEDIA/test-audio.m4a" "$MEDIA/test-video.mp4" > /dev/null 2>&1 &
  for _ in $(seq 40); do sleep 0.5; [ "$(ev 'skinampPlayer?.state')" = '"playing"' ] && break; done
  sleep 2
  ev 'window.__ev=[]; addEventListener("mousedown", e=>__ev.push(e.clientX+","+e.clientY), true); window.__log=[]; (function poll(){ const s=window.skinampPlayer?.state; if (__log.at(-1)!==s) __log.push(s); setTimeout(poll,5)})(); 1' >/dev/null
  iw=$(ev innerWidth); ih=$(ev innerHeight); ox=; oy=
  for w in $(xdotool search --onlyvisible --class skinamp); do
    eval "$(xdotool getwindowgeometry --shell "$w")"
    [ "$WIDTH" = "$iw" ] && [ "$HEIGHT" = "$ih" ] && { ox=$X; oy=$Y; break; }
  done
  if [ -z "$ox" ]; then echo "$name: main window not found"; else
    for act in pause play; do
      pt=$(ev "(c => c ? Math.round(c.x)+' '+Math.round(c.y) : '')((skinampSkin?.debugControls?.()||[]).find(c=>c.action==='$act'&&!c.target))" | tr -d '"')
      if [ -z "$pt" ]; then echo "$name: no $act control"; continue; fi
      set -- $pt
      ev '__log.length=0; __ev.length=0; 1' >/dev/null
      # Glide onto the point, as a hand would: hover handlers run and the X server has motion.
      for k in 0 1 2 3 4 5; do xdotool mousemove $((ox + $1 - 40 + 8*k)) $((oy + $2 - 25 + 5*k)); sleep 0.03; done
      xdotool click 1; sleep 1.5
      echo "$name: $act at ($1,$2) -> $(ev 'JSON.stringify({states: __log, mousedown: __ev})')"
    done
  fi
  pkill -f "[r]emote-debugging-port=$PORT"; sleep 2; rm -rf "$prof"
done
