#!/usr/bin/env bash
# LAVILLA scroll sequence on a RunPod GPU pod.  Usage:  bash render/render.sh [samples] [frames]
# Output: render/frames/f_0001.jpg ... and frames_1080p.zip in the bundle root.
set -euo pipefail
cd "$(dirname "$0")/.."
SAMPLES=${1:-128}; FRAMES=${2:-180}
BL=blender-5.3.1-linux-x64
if command -v apt-get >/dev/null; then
  apt-get update -qq && apt-get install -y -qq wget xz-utils zip libxrender1 libxxf86vm1 libxfixes3 libxi6 libxkbcommon0 libsm6 libgl1 libegl1 >/dev/null || true
fi
[ -x "$BL/blender" ] || { wget -q --show-progress "https://download.blender.org/release/Blender5.3/$BL.tar.xz"; tar xf "$BL.tar.xz"; rm "$BL.tar.xz"; }
python3 render/fetch_models.py
"./$BL/blender" -b --python render/build_scene.py -- --res 1920x1080 --samples "$SAMPLES" --frames "$FRAMES"
mkdir -p render/frames
"./$BL/blender" -b render/lavilla.blend --python render/gpu.py -a
zip -qr frames_1080p.zip render/frames
echo "DONE: $(ls render/frames | wc -l) frames -> $(pwd)/frames_1080p.zip"
