# Batch screenshots in one browser: python3 tools/shots.py out_dir name1 "query1" name2 "query2" ...
import sys
from playwright.sync_api import sync_playwright
out = sys.argv[1]; pairs = list(zip(sys.argv[2::2], sys.argv[3::2]))
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--use-angle=swiftshader','--enable-unsafe-swiftshader','--ignore-gpu-blocklist'])
    for name, q in pairs:
        pg = b.new_page(viewport={'width': 1024, 'height': 600})
        errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)))
        pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' and '404' not in m.text else None)
        pg.goto(f"http://localhost:4173/pennsim/{q}")
        try: pg.wait_for_selector('body[data-ready="1"]', timeout=120000)
        except Exception as e: errs.append('TIMEOUT')
        pg.wait_for_timeout(1800)
        pg.screenshot(path=f"{out}/{name}.png")
        print(name, 'errors:', errs[:5])
        pg.close()
    b.close()
