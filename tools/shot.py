# Headless screenshot helper: python3 tools/shot.py "<query>" out.png [width height wait_ms]
import sys, time
from playwright.sync_api import sync_playwright
q = sys.argv[1]; out = sys.argv[2]
w = int(sys.argv[3]) if len(sys.argv) > 3 else 1280
h = int(sys.argv[4]) if len(sys.argv) > 4 else 720
wait = int(sys.argv[5]) if len(sys.argv) > 5 else 2500
url = f"http://localhost:4173/pennsim/{q}"
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--use-angle=swiftshader','--enable-unsafe-swiftshader','--ignore-gpu-blocklist','--enable-webgl'])
    pg = b.new_page(viewport={'width': w, 'height': h})
    logs = []
    pg.on('console', lambda m: logs.append(f'{m.type}: {m.text}'))
    pg.on('pageerror', lambda e: logs.append(f'PAGEERROR: {e}'))
    pg.goto(url)
    try:
        pg.wait_for_selector('body[data-ready="1"]', timeout=120000)
    except Exception as e:
        logs.append(f'TIMEOUT waiting for ready: {e}')
        logs.append('loading text: ' + pg.inner_text('#loading-text'))
    pg.wait_for_timeout(wait)
    pg.screenshot(path=out)
    for l in logs[-25:]: print(l)
    b.close()
