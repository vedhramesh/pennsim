// Print a camera URL in front of a named building's wall facing a compass direction.
// npx tsx tools/viewpos.ts "<name regex>" <N|E|S|W|deg> [dist] [pitch]
import { readFileSync, readdirSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { decodeBundle } from '../shared/format';
const [re, faceArg, distArg, pitchArg] = process.argv.slice(2);
const FACE: Record<string, number> = { N: 0, E: 90, S: 180, W: 270 };
const want = FACE[faceArg!.toUpperCase()] ?? Number(faceArg);
const dist = Number(distArg ?? 25);
let best = null as { L: number; mx: number; mz: number; b: number } | null;
for (const fn of readdirSync('public/data/chunks')) {
  const bd = decodeBundle<any>(gunzipSync(readFileSync('public/data/chunks/' + fn)));
  const a = bd.arrays as any;
  bd.meta.buildings.forEach((m: any, i: number) => {
    if (!m.name || !new RegExp(re!, 'i').test(m.name) || m.id.includes('~')) return;
    for (let p = 0; p < a.bp_building.length; p++) {
      if (a.bp_building[p] !== i) continue;
      const r = a.bp_ringStart[p];
      const v0 = a.br_vertStart[r];
      const v1 = a.br_vertStart[r + 1];
      const pts: [number, number][] = [];
      for (let v = v0; v < v1; v++) pts.push([a.bv_xz[v * 2], a.bv_xz[v * 2 + 1]]);
      let area = 0;
      for (let k = 0; k < pts.length; k++) { const p0 = pts[k]!, p1 = pts[(k + 1) % pts.length]!; area += p0[0] * p1[1] - p1[0] * p0[1]; }
      for (let k = 0; k < pts.length; k++) {
        const p0 = pts[k]!, p1 = pts[(k + 1) % pts.length]!;
        const dx = p1[0] - p0[0], dz = p1[1] - p0[1], L = Math.hypot(dx, dz);
        if (L < 2) continue;
        let n = [dz / L, -dx / L];
        if (area < 0) n = [-n[0]!, -n[1]!];
        const b = ((Math.atan2(n[0]!, -n[1]!) * 180) / Math.PI + 360) % 360;
        const dev = Math.abs(((b - want + 540) % 360) - 180);
        if (dev > 40) continue;
        if (!best || L > best.L) best = { L, mx: (p0[0] + p1[0]) / 2 + n[0]! * dist, mz: (p0[1] + p1[1]) / 2 + n[1]! * dist, b };
      }
    }
  });
}
const w = best as { L: number; mx: number; mz: number; b: number } | null;
if (!w) throw new Error('no wall');
const h = (w.b + 180) % 360;
console.log(`?hud=0&pos=${w.mx.toFixed(1)},${w.mz.toFixed(1)},${h.toFixed(0)}&cam=${h.toFixed(0)},${pitchArg ?? 12},6`);
