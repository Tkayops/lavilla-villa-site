#!/usr/bin/env bash
# Quick GPU preview pass: a few frames of each shot at 960x540, 32 spp -> render/previews/<shot>_NNNN.jpg
set -euo pipefail
cd "$(dirname "$0")/.."
BL=blender-5.3.1-linux-x64
mkdir -p render/previews logs
cat > render/_prev.py <<'PY'
import bpy, os
s = bpy.context.scene; s.render.resolution_x, s.render.resolution_y = 960, 540
s.cycles.samples = 32; s.cycles.use_adaptive_sampling = False
shot = os.path.basename(bpy.data.filepath).replace('lavilla_', '').replace('.blend', '')
s.render.filepath = os.path.join(os.path.dirname(bpy.data.filepath), 'previews', shot + '_')
PY
declare -A F=( [stills]="1 2 3 4 5 6 7 8 9" [pool]="1 60 120" [masterplan]="1 60 120" [daynight]="1 40 80 100 120" [story]="1 60 120 200 330" [build]="40 120 200 240" [orbit]="1 40 80" )
for shot in "${!F[@]}"; do
  args=(); for f in ${F[$shot]}; do args+=(-f "$f"); done
  "./$BL/blender" -b "render/lavilla_$shot.blend" --python render/gpu.py --python render/_prev.py "${args[@]}" > "logs/prev_$shot.log" 2>&1 &
done
wait; echo "PREVIEWS DONE: $(ls render/previews | wc -l)"
