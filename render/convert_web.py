"""Convert rendered frames into the site's two tiers (run where the frames are, e.g. on the pod):
   render/frames/<shot>/f_NNNN.jpg  ->  web/seq4k/<shot>/f_NNNN.webp (3840 wide)  +  web/seq/<shot>/f_NNNN.webp (1920 wide)
   stills -> web/seq/stills/<name>.webp (2560 wide). meta.json is carried over with frames/width/height/ext."""
import glob, json, os, sys
from concurrent.futures import ProcessPoolExecutor
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC, OUT = os.path.join(ROOT, 'render', 'frames'), os.path.join(ROOT, 'web')

def one(job):
    src, dst4k, dst1k = job
    im = Image.open(src).convert('RGB')
    if dst4k: im.save(dst4k, 'WEBP', quality=80, method=4)
    im.resize((1920, round(1920 * im.height / im.width)), Image.LANCZOS).save(dst1k, 'WEBP', quality=78, method=4)

def main(shots):
    jobs = []
    for shot in shots:
        meta = json.load(open(os.path.join(SRC, shot, 'meta.json')))
        frames = sorted(glob.glob(os.path.join(SRC, shot, 'f_*.jpg')))
        if shot == 'stills':
            d = os.path.join(OUT, 'seq', 'stills'); os.makedirs(d, exist_ok=True)
            for f, name in zip(frames, meta['stills']):
                im = Image.open(f).convert('RGB'); im.resize((2560, 1440), Image.LANCZOS).save(os.path.join(d, name + '.webp'), 'WEBP', quality=84, method=4)
            continue
        d4, d1 = os.path.join(OUT, 'seq4k', shot), os.path.join(OUT, 'seq', shot)
        os.makedirs(d4, exist_ok=True); os.makedirs(d1, exist_ok=True)
        for f in frames:
            n = os.path.basename(f).replace('.jpg', '.webp'); jobs.append((f, os.path.join(d4, n), os.path.join(d1, n)))
        for d, w, h in ((d4, 3840, 2160), (d1, 1920, 1080)):
            m = dict(meta, frames=len(frames), width=w, height=h, ext='webp'); json.dump(m, open(os.path.join(d, 'meta.json'), 'w'), ensure_ascii=False)
    with ProcessPoolExecutor() as ex: list(ex.map(one, jobs, chunksize=8))
    print('converted', len(jobs), 'frames')

main(sys.argv[1:] or ['stills', 'pool', 'masterplan', 'story', 'build', 'orbit', 'daynight'])
