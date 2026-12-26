# LAVILLA — design & build studio, Bali

Interactive construction-company website whose visuals are a photoreal Cycles render of a villa,
played back as scroll / drag / slider-driven image sequences.

- `index.html` + `assets/js/seqplayer.js` + `assets/js/site.js` — the site (Russian copy)
- `assets/seq/<shot>/` — rendered frames (WebP) + `meta.json`: `story` (360), `build` (240), `orbit` (120), `daynight` (120), `stills/`
- `legacy.html` — previous version (photo hero + real-time Three.js scene, `?live`)
- `render/` — Blender pipeline: `build_scene.py` rebuilds the scene from `manifest.json` (exported by `legacy.html` → `exportManifest()`), `render_all.sh` renders every shot on a GPU pod (RunPod), `fetch_models.py` downloads the large Poly Haven trees
- `assets/models/`, `assets/pbr/` — Poly Haven CC0 models and textures

Run locally: `python3 -m http.server 5178` and open http://localhost:5178.
