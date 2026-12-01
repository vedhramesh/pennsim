# Scan the playable area for invisible collision. python3 tools/colscan.py [step]
import sys, json, collections
from playwright.sync_api import sync_playwright
step = float(sys.argv[1]) if len(sys.argv) > 1 else 4
man = json.load(open('public/data/manifest.json'))
xs = [p[0] for p in man['playable'][0]]; zs = [p[1] for p in man['playable'][0]]
X0, X1, Z0, Z1 = min(xs), max(xs), min(zs), max(zs)
T = 300
hits = []
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--use-angle=swiftshader','--enable-unsafe-swiftshader','--ignore-gpu-blocklist'])
    pg = b.new_page(viewport={'width': 320, 'height': 200})
    pg.on('pageerror', lambda e: print('PAGEERR', e))
    pg.goto("http://localhost:4173/pennsim/?hud=0&scan=1")
    pg.wait_for_selector('body[data-ready="1"]', timeout=180000)
    x = X0
    while x < X1:
        z = Z0
        while z < Z1:
            h = pg.evaluate(f"window.__colscan({x},{z},{min(x+T,X1)},{min(z+T,Z1)},{step})")
            hits += h
            print(f"tile {x:.0f},{z:.0f}: {len(h)}", flush=True)
            z += T
        x += T
    b.close()
cl = collections.Counter((round(h['x']/8)*8, round(h['z']/8)*8) for h in hits)
json.dump(hits, open('/tmp/colscan.json','w'))
print('total', len(hits), 'clusters', len(cl))
for (cx, cz), n in cl.most_common(60): print(cx, cz, n)
