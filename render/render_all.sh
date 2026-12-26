#!/usr/bin/env bash
# All LAVILLA shots on a RunPod GPU pod.  Usage:  bash render/render_all.sh [samples] [parallel] [shots...]
# Renders story(360) build(240) orbit(120) daynight(120) pool(120) masterplan(120) stills(9) at $RES (default 3840x2160), PAR Blender processes per shot
# sharing the GPU (keeps it busy while each process does its per-frame CPU scene update).
set -euo pipefail
cd "$(dirname "$0")/.."
SAMPLES=${1:-128}; PAR=${2:-3}; shift $(( $# > 2 ? 2 : $# )) || true
SHOTS=${*:-stills pool masterplan story build orbit daynight}
RES=${RES:-3840x2160}
BL=blender-5.3.1-linux-x64
mkdir -p logs
if command -v apt-get >/dev/null; then
  apt-get update -qq && apt-get install -y -qq wget xz-utils zip libxrender1 libxxf86vm1 libxfixes3 libxi6 libxkbcommon0 libsm6 libgl1 libegl1 >/dev/null || true
fi
[ -x "$BL/blender" ] || { wget -q "https://download.blender.org/release/Blender5.3/$BL.tar.xz"; tar xf "$BL.tar.xz"; rm "$BL.tar.xz"; }
python3 render/fetch_models.py
for shot in $SHOTS; do
  echo "== build $shot"
  "./$BL/blender" -b --python render/build_scene.py -- --shot "$shot" --res "$RES" --samples "$SAMPLES" > "logs/build_$shot.log" 2>&1
  grep "BUILD OK" "logs/build_$shot.log"
done
if [ -n "${PREVIEW_ONLY:-}" ]; then bash render/preview.sh; exit 0; fi   # PREVIEW_ONLY=1: build everything, quick GPU previews, stop
for shot in $SHOTS; do
  N=$(python3 -c "import json;print(json.load(open('render/frames/$shot/meta.json'))['frames'])")
  P=$(( N < PAR ? N : PAR ))
  echo "== render $shot ($N frames, $P processes)"; t0=$(date +%s)
  for ((k=0; k<P; k++)); do
    s=$(( 1 + k * N / P )); e=$(( (k + 1) * N / P ))
    "./$BL/blender" -b "render/lavilla_$shot.blend" --python render/gpu.py -s "$s" -e "$e" -a > "logs/render_${shot}_$k.log" 2>&1 &
  done
  wait
  echo "   $shot done in $(( $(date +%s) - t0 ))s: $(ls render/frames/$shot/*.jpg | wc -l) frames"
done
zip -qr -0 renders_$RES.zip render/frames
echo "DONE -> $(pwd)/renders_$RES.zip"
