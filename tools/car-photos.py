"""Car photo textures: rectify free-licensed Commons photos onto three of the procedural car models.

    python3 tools/car-photos.py            # writes public/cars/{camry,crv,f150}.webp
    python3 tools/car-photos.py --debug    # also writes /tmp/carphotos-debug/*.png with guides

Sources (data/carphotos/*.jpg) are screenshots of the 1920 px Commons thumbnails; credits are in
public/cars/CREDITS.md. Each model gets one 1024x2048 atlas: the photo cells in the top half, and
the same cells' paint mask (1 = body paint, tinted per car in the game) in the bottom half:
  side   (0,0)-(1024,400):    z from front (left) to rear (right), y from the ground up
  front  (0,400)-(512,912):   x from the car's right (-x) to its left (+x), as seen from ahead;
                              y from the hood's leading edge down to the ground
  rear   (512,400)-(1024,912): x from the car's left (+x) to its right (-x), as seen from behind;
                              y from the top of the trunk lid / tailgate (SUV: roof) down

The side is a perspective warp pinned on four points in each photo: the top and bottom of both
near-side tyres (at the model's wheelbase, 0 and 2 x wheel radius). The tyres are the only parts
whose real size we know for sure, so the photo is measured with them; the three models' side
profiles are then traced from the rectified photos (SIDE_PROFILES in carModels.ts). The front-left photo gives the
front half of the side, the rear-left photo the rear half, cross-faded through the middle doors.
The front and rear are warped from the near half of the nose / tail and mirrored about the badge
line. Badges, lettering and licence plates are painted out before warping.
"""
import os
import sys

import cv2
import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, 'data', 'carphotos')
OUT = os.path.join(ROOT, 'public', 'cars')
DEBUG = '--debug' in sys.argv
DBG = '/tmp/carphotos-debug'

# model dimensions (must match CAR_SPECS in src/traffic/carModels.ts)
SPECS = {
    'camry': dict(L=4.88, W=1.84, H=1.445, wb=2.825, wr=0.33, belt=1.0, kind='sedan'),
    'crv': dict(L=4.6, W=1.86, H=1.69, wb=2.66, wr=0.37, belt=1.15, kind='suv'),
    'f150': dict(L=5.89, W=2.03, H=1.96, wb=3.68, wr=0.42, belt=1.42, bedTop=1.47, kind='pickup'),
}

# Points picked by eye on a 50 px grid over each photo (pixels of the 1527 px wide screenshots).
#   wF / wR: front / rear tyre as (x of the hub, y of the tyre's top, y of its bottom)
#   nose / tail: near half of the front / rear face: [centre top, outer top, outer bottom, centre bottom].
#     Top is the hood's leading edge / the top of the trunk lid or tailgate, bottom the bumper's
#     lower edge; they're stretched onto the model's nose and tail (face_ys).
#   erase: badges, lettering, plates (x0, y0, x1, y1)
#   paint: how to tell body paint from everything else
PHOTOS = {
    'camry': {
        'fl': dict(wF=(610, 430, 678), wR=(1321, 357, 548),
                   nose=[(130, 374), (497, 384), (480, 634), (112, 590)],
                   erase=[(112, 410, 152, 455)]),
        'rl': dict(wF=(195, 353, 538), wR=(851, 422, 677),
                   tail=[(1362, 290), (1108, 278), (1078, 600), (1342, 545)],
                   erase=[(1346, 286, 1382, 326), (1320, 322, 1398, 343), (1312, 348, 1380, 416), (1372, 392, 1398, 408)]),
        'paint': dict(kind='white'),
    },
    'crv': {
        'fl': dict(wF=(675, 479, 724), wR=(1281, 439, 638),
                   nose=[(230, 372), (580, 380), (548, 655), (228, 622)],
                   erase=[(208, 394, 256, 446), (164, 504, 242, 580)]),
        'rl': dict(wF=(245, 424, 630), wR=(787, 477, 720),
                   tail=[(1242, 180), (992, 194), (905, 640), (1236, 608)],
                   erase=[(1226, 300, 1268, 346), (1086, 414, 1160, 440), (1332, 400, 1366, 420), (1198, 434, 1288, 500)]),
        'paint': dict(kind='grey'),
    },
    'f150': {
        'fl': dict(wF=(552, 487, 746), wR=(1300, 451, 659),
                   nose=[(138, 350), (432, 360), (440, 626), (140, 640)],
                   erase=[(100, 410, 170, 460), (632, 346, 706, 376), (84, 532, 158, 600), (1364, 310, 1456, 342)]),
        'rl': dict(wF=(120, 451, 655), wR=(862, 480, 734),
                   tail=[(1336, 290), (1160, 288), (1115, 580), (1330, 574)],
                   erase=[(1306, 352, 1368, 396), (152, 336, 214, 362), (908, 344, 1052, 380), (1288, 492, 1360, 558), (1236, 420, 1424, 460)]),
        'paint': dict(kind='red'),
    },
}

SIDE = (0, 0, 1024, 400)
FRONT = (0, 400, 512, 912)
REAR = (512, 400, 1024, 912)


def ranges(sp):
    """Model-space extents of each atlas region (mirrored in carModels.ts)."""
    return {
        'side': (-sp['L'] / 2 - 0.1, sp['L'] / 2 + 0.1, 0.0, sp['H'] + 0.1),  # zmin zmax ymin ymax
        'front': (-sp['W'] / 2, sp['W'] / 2, 0.0, sp['belt'] - 0.12),
        'rear': (-sp['W'] / 2, sp['W'] / 2, 0.0, tail_top(sp)),
    }


def tail_top(sp):
    if sp['kind'] == 'suv':
        return sp['H']
    if sp['kind'] == 'pickup':
        return sp['bedTop'] + 0.01
    return sp['belt'] - 0.08


def face_ys(sp):
    """Model heights of the nose's and tail's top and bottom edges (as built in carModels.ts)."""
    clr = max(0.16, sp['wr'] * 0.5)
    nose = (sp['belt'] - 0.14, clr)
    if sp['kind'] == 'suv':
        tail = (sp['H'] - 0.04, clr)  # quad top on the roof spoiler
    elif sp['kind'] == 'pickup':
        tail = (sp['bedTop'], clr)
    else:
        tail = (sp['belt'] - 0.1, clr)
    return nose, tail


def load(name, view, spec):
    img = cv2.imread(os.path.join(SRC, f'{name}_{view}.jpg'), cv2.IMREAD_COLOR)
    mask = np.zeros(img.shape[:2], np.uint8)
    for x0, y0, x1, y1 in spec.get('erase', []):
        mask[y0:y1, x0:x1] = 255
    if mask.any():
        img = cv2.inpaint(img, mask, 9, cv2.INPAINT_TELEA)
    return img.astype(np.float32) / 255.0


def warp(img, H, X, Y):
    """Sample img at the photo positions of model points (X, Y) through homography H (model -> photo)."""
    pts = np.stack([X.ravel(), Y.ravel(), np.ones(X.size)], 0)
    q = H @ pts
    u = (q[0] / q[2]).reshape(X.shape).astype(np.float32)
    v = (q[1] / q[2]).reshape(X.shape).astype(np.float32)
    return cv2.remap(img, u, v, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)


def side_of(img, p, sp, rng, w, h):
    zf, zr = sp['wb'] / 2, -sp['wb'] / 2
    d = 2 * sp['wr']
    src = np.float32([[zf, 0], [zr, 0], [zr, d], [zf, d]])
    (xf, tf, bf), (xr, tr, br) = p['wF'], p['wR']
    dst = np.float32([[xf, bf], [xr, br], [xr, tr], [xf, tf]])
    H = cv2.getPerspectiveTransform(src, dst)
    zmin, zmax, ymin, ymax = rng
    Z, Y = np.meshgrid(zmax - (np.arange(w) + 0.5) / w * (zmax - zmin), ymax - (np.arange(h) + 0.5) / h * (ymax - ymin))
    return warp(img, H, Z, Y), Z, Y


def face_of(img, quad, ys, xo, rng, w, h, flip):
    """Near half of the nose / tail, mirrored. flip: image-right is -x (seen from behind)."""
    top, bot = ys
    src = np.float32([[0, top], [xo, top], [xo, bot], [0, bot]])
    H = cv2.getPerspectiveTransform(src, np.float32(quad))
    xmin, xmax, ymin, ymax = rng
    xs = xmin + (np.arange(w) + 0.5) / w * (xmax - xmin)
    if flip:
        xs = xs[::-1]
    X, Y = np.meshgrid(np.abs(xs), ymax - (np.arange(h) + 0.5) / h * (ymax - ymin))
    return warp(img, H, X, Y)


def paint_mask(rgb, kind):
    hsv = cv2.cvtColor((rgb * 255).astype(np.uint8), cv2.COLOR_BGR2HSV).astype(np.float32)
    s = hsv[..., 1] / 255.0
    v = hsv[..., 2] / 255.0
    hue = hsv[..., 0] * 2.0
    if kind == 'white':
        m = np.clip((v - 0.52) / 0.12, 0, 1) * np.clip((0.22 - s) / 0.08, 0, 1)
    elif kind == 'grey':
        m = np.clip((v - 0.26) / 0.07, 0, 1) * np.clip((0.84 - v) / 0.08, 0, 1) * np.clip((0.2 - s) / 0.07, 0, 1)
    else:  # red
        red = np.minimum(np.abs(hue - 0), np.abs(hue - 360)) < 22
        m = red * np.clip((s - 0.38) / 0.12, 0, 1) * np.clip((v - 0.18) / 0.08, 0, 1)
    m = cv2.GaussianBlur(m.astype(np.float32), (0, 0), 1.2)
    return np.clip(m, 0, 1)


def build(name):
    sp = SPECS[name]
    P = PHOTOS[name]
    rng = ranges(sp)
    fl = load(name, 'fl', P['fl'])
    rl = load(name, 'rl', P['rl'])
    atlas = np.zeros((1024, 1024, 3), np.float32)
    alpha = np.zeros((1024, 1024), np.float32)

    # side: front half from the front-left photo, rear half from the rear-left one
    w, h = SIDE[2] - SIDE[0], SIDE[3] - SIDE[1]
    a, Z, Y = side_of(fl, P['fl'], sp, rng['side'], w, h)
    b, _, _ = side_of(rl, P['rl'], sp, rng['side'], w, h)
    t = np.clip((Z + 0.35) / 0.7, 0, 1)[..., None]  # 1 at the front, 0 at the rear
    side = a * t + b * (1 - t)
    m = paint_mask(side, P['paint']['kind'])
    # never the wheels (silver rims look like white paint)
    for zc in (sp['wb'] / 2, -sp['wb'] / 2):
        m[np.hypot(Z - zc, Y - sp['wr']) < sp['wr'] * 1.08] = 0
    atlas[SIDE[1]:SIDE[3], SIDE[0]:SIDE[2]] = side
    alpha[SIDE[1]:SIDE[3], SIDE[0]:SIDE[2]] = m

    # nose (front-left photo) and tail (rear-left photo)
    xo = sp['W'] / 2 - 0.06
    fw, fh = FRONT[2] - FRONT[0], FRONT[3] - FRONT[1]
    ny, ty = face_ys(sp)
    nose = face_of(fl, P['fl']['nose'], ny, xo, rng['front'], fw, fh, False)
    tail = face_of(rl, P['rl']['tail'], ty, xo, rng['rear'], fw, fh, True)
    atlas[FRONT[1]:FRONT[3], FRONT[0]:FRONT[2]] = nose
    atlas[REAR[1]:REAR[3], REAR[0]:REAR[2]] = tail
    alpha[FRONT[1]:FRONT[3], FRONT[0]:FRONT[2]] = paint_mask(nose, P['paint']['kind'])
    alpha[REAR[1]:REAR[3], REAR[0]:REAR[2]] = paint_mask(tail, P['paint']['kind'])

    # body brightness under the mask, so the game can re-tint it (out = colour * lum / bodyLum)
    lum = atlas[..., 0] * 0.114 + atlas[..., 1] * 0.587 + atlas[..., 2] * 0.299
    body = float(np.median(lum[alpha > 0.9])) if (alpha > 0.9).any() else 0.7

    # photo on top, paint mask below (browsers decode images premultiplied, so an alpha channel
    # would lose the photo wherever the mask is 0)
    rgb = atlas[..., ::-1]  # BGR -> RGB
    both = np.vstack([rgb, np.repeat(alpha[..., None], 3, 2)])
    out8 = (np.clip(both, 0, 1) * 255 + 0.5).astype(np.uint8)
    os.makedirs(OUT, exist_ok=True)
    from PIL import Image

    Image.fromarray(out8, 'RGB').save(os.path.join(OUT, f'{name}.webp'), quality=88, method=6)
    if DEBUG:
        os.makedirs(DBG, exist_ok=True)
        dbg = (atlas[..., ::-1] * 255).astype(np.uint8).copy()
        sx = lambda z: int((rng['side'][1] - z) / (rng['side'][1] - rng['side'][0]) * w)
        sy = lambda y: int((rng['side'][3] - y) / (rng['side'][3] - rng['side'][2]) * h)
        for zc in (sp['wb'] / 2, -sp['wb'] / 2):
            cv2.circle(dbg, (sx(zc), sy(sp['wr'])), int(sp['wr'] / (rng['side'][3] - rng['side'][2]) * h), (0, 255, 255), 1)
        for k in range(0, int((rng['side'][3]) * 10) + 1):
            cv2.line(dbg, (0, sy(k / 10)), (w, sy(k / 10)), (255, 0, 255) if k % 5 == 0 else (120, 0, 120), 1)
            cv2.putText(dbg, f'{k / 10:.1f}', (2, sy(k / 10) - 2), cv2.FONT_HERSHEY_PLAIN, 0.8, (255, 255, 0), 1)
        zz = -int(sp['L'] * 5) / 10
        while zz <= sp['L'] / 2 + 0.1:
            k = round(zz * 10)
            cv2.line(dbg, (sx(zz), 0), (sx(zz), h), (255, 0, 255) if k % 5 == 0 else (120, 0, 120), 1)
            if k % 5 == 0:
                cv2.putText(dbg, f'{zz:.1f}', (sx(zz) + 2, 12), cv2.FONT_HERSHEY_PLAIN, 0.8, (255, 255, 0), 1)
            zz += 0.1
        cv2.line(dbg, (0, sy(sp['H'])), (w, sy(sp['H'])), (0, 255, 0), 1)
        cv2.line(dbg, (sx(sp['L'] / 2), 0), (sx(sp['L'] / 2), h), (0, 255, 0), 1)
        cv2.line(dbg, (sx(-sp['L'] / 2), 0), (sx(-sp['L'] / 2), h), (0, 255, 0), 1)
        m3 = (alpha * 255).astype(np.uint8)
        cv2.imwrite(os.path.join(DBG, f'{name}.png'), cv2.cvtColor(np.vstack([dbg, cv2.cvtColor(m3, cv2.COLOR_GRAY2RGB)]), cv2.COLOR_RGB2BGR))
    return body


if __name__ == '__main__':
    for n in SPECS:
        print(n, 'body lum', round(build(n), 3))
