"""Download the Poly Haven (CC0) models that are too big to upload from home: run on the pod."""
import json, os, urllib.request

SITE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WANT = {'trees': ['island_tree_01', 'island_tree_02', 'island_tree_03'], 'interior': ['sofa_02']}
UA = {'User-Agent': 'lavilla-render/1.0'}

def get(url):
    return urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=120).read()

for folder, ids in WANT.items():
    for a in ids:
        base = os.path.join(SITE, 'assets', 'models', folder, a)
        g = json.loads(get(f'https://api.polyhaven.com/files/{a}'))['gltf']['1k']['gltf']
        files = {os.path.basename(g['url']): g['url'], **{k: v['url'] for k, v in g.get('include', {}).items()}}
        for rel, url in files.items():
            out = os.path.join(base, rel)
            if os.path.exists(out): continue
            os.makedirs(os.path.dirname(out), exist_ok=True)
            open(out, 'wb').write(get(url))
        print('ok', folder, a)
