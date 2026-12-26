# LAVILLA — design & build studio, Bali

Interactive construction-company website whose visuals are a photoreal Cycles render of a villa,
played back as scroll / drag / slider-driven image sequences.

- `index.html` + `assets/js/seqplayer.js` + `assets/js/site.js` — the site (Russian copy)
- `assets/seq/<shot>/` — rendered frames (WebP) + `meta.json`: `story` (360), `build` (240), `orbit` (120), `daynight` (120), `stills/`
- `legacy.html` — previous version (photo hero + real-time Three.js scene, `?live`)
- `render/` — Blender pipeline: `build_scene.py` rebuilds the scene from `manifest.json` (exported by `legacy.html` → `exportManifest()`), `render_all.sh` renders every shot on a GPU pod (RunPod), `fetch_models.py` downloads the large Poly Haven trees
- `assets/models/`, `assets/pbr/` — Poly Haven CC0 models and textures

## Run locally

The site is plain static files (no build step), but it must be served over HTTP: browsers block
ES modules and image loading from `file://`, so opening `index.html` directly won't work.

1. Clone the repo:
   ```bash
   git clone https://github.com/Tkayops/lavilla-villa-site.git
   cd lavilla-villa-site
   ```
2. Start a local web server from the repo root (Python 3 is all you need):
   ```bash
   python3 -m http.server 5178
   ```
   Any static server works too, e.g. `npx serve -l 5178`.
3. Open http://localhost:5178 in a modern browser (Chrome, Edge, Firefox, Safari).

Other pages:
- http://localhost:5178/legacy.html — previous version; add `?live` for the real-time Three.js scene
- http://localhost:5178/bake-test.html — photo-bake test for the AI-generated model

Notes:
- First load pulls ~180 MB of frames progressively; scrubbing works before everything has loaded.
- Three.js (legacy page only) and fonts load from CDNs, so an internet connection is needed for those.
- Stop the server with `Ctrl+C`.

## Re-render the frames (optional)

Needs Blender 5.3 and an NVIDIA GPU (e.g. a RunPod RTX 4090/5090 pod):
```bash
bash render/render_all.sh 128 3            # samples, parallel Blender processes
bash render/render_all.sh 128 3 orbit      # or only selected shots
```
Frames land in `render/frames/<shot>/`; convert them to WebP into `assets/seq/<shot>/`.
