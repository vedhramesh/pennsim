// 1920 Commons' Locust Walk entrance, from Vedh's photo (scaled off the two 6 ft door pairs). The
// walls (concrete base, glass band round the curve, silver metal panels) are data/facades.json, and
// data/porches.json carves one recess ~5.2 m wide from the entrance floor to a soffit at ~6 m, with
// the doors at its back. This adds what's inside it: the concrete beam across the front with
// CLASS OF 1920 COMMONS on it (2.4 - 3.75 m; really the edge of the floor above, so it runs back to
// the glass), the glazing at the back above it, and the wood soffit.
// The entrance floor is the Locust Walk bridge deck's level; the build puts its height over the
// ground here in the label. Frame: x along the front, z out toward the walk, z = 0 the wall.
import * as THREE from 'three';
import { registerPlacement } from './index';
import { frameFor } from './statues';

const GLASS = [0.34, 0.39, 0.43];
const FRAME = [0.8, 0.81, 0.8];
const CONCRETE = [0.82, 0.81, 0.78];
const WOOD = [0.6, 0.43, 0.28];

/** Spaced sans-serif letters on a transparent plane, `w` x `h` m, facing `dir`, centred on `at`. */
function letters(text: string, at: THREE.Vector3, dir: THREE.Vector3, w: number, h: number, color: string): THREE.Mesh {
  const c = document.createElement('canvas');
  c.width = 2048;
  c.height = Math.max(32, Math.round((2048 * h) / w));
  const g = c.getContext('2d')!;
  g.fillStyle = color;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  let fs = c.height * 0.82;
  const font = () => `500 ${fs}px 'Helvetica Neue', Arial, sans-serif`;
  g.font = font();
  // the real lettering is widely spaced; fit it to the width
  const spaced = text.split('').join('  ');
  while (g.measureText(spaced).width > c.width * 0.99 && fs > 8) {
    fs *= 0.96;
    g.font = font();
  }
  g.fillText(spaced, c.width / 2, c.height / 2);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false }));
  m.position.copy(at);
  m.rotation.y = Math.atan2(dir.x, dir.z);
  m.renderOrder = 2;
  return m;
}

registerPlacement('commons1920Bay', (ctx) => {
  const f = frameFor(ctx);
  const F = Math.max(0, Math.min(3, Number(ctx.label) || 0)); // entrance floor over the ground here
  const HW = 2.6; // half the recess (porches.json w 5.2)
  const D = 1.3; // its depth (porches.json d)
  const B0 = F + 2.4; // the beam
  const B1 = F + 3.75;
  const TOP = F + 6.0; // the soffit
  // the beam, back to the glass: its underside is the ceiling over the doors
  f.box(-HW, B0, -D, HW, B1, 0, CONCRETE);
  // the glazing at the back, above the beam: three tall panes in light frames
  f.box(-HW, B1, -D, HW, TOP, -D + 0.04, GLASS);
  for (const x of [-HW + 0.05, -0.87, 0.87, HW - 0.05]) f.box(x - 0.05, B1, -D + 0.04, x + 0.05, TOP, -D + 0.08, FRAME);
  for (const y of [B1 + 0.05, TOP - 0.05]) f.box(-HW, y - 0.05, -D + 0.04, HW, y + 0.05, -D + 0.08, FRAME);
  // the wood soffit
  f.box(-HW, TOP - 0.04, -D, HW, TOP, 0, WOOD);
  // the name, across the beam and the wall either side (photo: ~9.7 m long, letters ~0.45 m)
  const at = f.p(0, F + 2.8, 0.02);
  const dir = f.p(0, 0, 1).sub(f.p(0, 0, 0)).normalize();
  ctx.extras.push(letters('CLASS OF 1920 COMMONS', at, dir, 9.7, 0.62, '#2b2b2b'));
});
