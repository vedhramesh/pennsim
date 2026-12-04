// The Quadrangle (hero 'quad'): its houses, the passages through them and the Junior Balcony,
// read off OSM and the LiDAR. data/quad.json adds what those don't say (see its comment).
//
// The city draws the whole Quad as one footprint. OSM has every house as its own building, so
// the footprint is shared out between them: each house takes the part of the footprint within a
// metre or two of its OSM outline (first come, first served), and anything left over goes to the
// nearest house. Every edge of every share is either on the Quad's outside (a street or a
// courtyard) or a party wall with a neighbour. Heights come from the LiDAR's top surface: the
// ridge is the 90th percentile over the house, the eave the 30th percentile of a strip just inside
// its outside walls.
import type { QuadData, QuadHouse, QuadPassage } from '../../shared/format';
import type { Lidar } from './lidar';
import type { OsmData, OsmLine } from './osm';
import { bufferPolygon, cleanRing, difference, intersect, multiArea, orient, pointInPoly, pointInRing, ringCentroid, segIntersect, signedArea, union, type MultiPoly, type Poly, type Pt, type Ring } from './geom';

export interface QuadCfg {
  passages?: { name: string; pts: Pt[] }[];
  arches?: Record<string, { w: number; h: number; tower?: string }>;
  towers?: Record<string, string>;
  balcony?: { osm: string; gaps: Pt[] };
  steps?: { name: string; top: Pt; bottom: Pt; w: number; yTop: number; yBottom: number }[];
  fences?: { name: string; pts: Pt[]; gate?: Pt }[];
  landings?: { name: string; pts: Pt[]; w: number; y: number }[];
}

const q = (v: number[], f: number) => {
  if (!v.length) return NaN;
  const s = v.slice().sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.round(f * (s.length - 1))))]!;
};
function segDist(p: Pt, a: Pt, b: Pt): number {
  const dx = b[0] - a[0];
  const dz = b[1] - a[1];
  const l2 = dx * dx + dz * dz || 1e-9;
  const u = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / l2));
  return Math.hypot(p[0] - a[0] - dx * u, p[1] - a[1] - dz * u);
}
/** Drop spikes (vertices the outline doubles back at) and slivers of edge the clipping leaves. */
function despike(r: Ring): Ring {
  const R = r.slice();
  for (let guard = 0; guard < 60 && R.length > 3; guard++) {
    const n = R.length;
    let hit = -1;
    for (let i = 0; i < n && hit < 0; i++) {
      const a = R[(i - 1 + n) % n]!;
      const b = R[i]!;
      const c = R[(i + 1) % n]!;
      const l1 = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const l2 = Math.hypot(c[0] - b[0], c[1] - b[1]);
      if (l1 < 0.25 || (l2 > 1e-6 && ((b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1])) / (l1 * l2) < -0.8)) hit = i;
    }
    if (hit < 0) break;
    R.splice(hit, 1);
  }
  return R;
}
const ringDist = (p: Pt, r: Ring) => {
  let d = Infinity;
  for (let i = 0; i < r.length; i++) d = Math.min(d, segDist(p, r[i]!, r[(i + 1) % r.length]!));
  return d;
};

/** The flights and fences in data/quad.json, as OSM lines (stairs and barriers draw them). */
export function quadOsmLines(cfg: QuadCfg): OsmLine[] {
  const out: OsmLine[] = [];
  (cfg.steps ?? []).forEach((s, i) =>
    out.push({
      id: `quad-steps-${i}`,
      tags: { highway: 'steps', width: String(s.w), handrail: 'yes', 'pennsim:y': `${s.yBottom},${s.yTop}` },
      pts: [s.bottom, s.top],
      closed: false,
    }),
  );
  (cfg.fences ?? []).forEach((f, i) => {
    const tags = { barrier: 'fence', fence_type: 'railings', height: '1.5' };
    if (!f.gate) {
      out.push({ id: `quad-fence-${i}`, tags, pts: f.pts, closed: false });
      return;
    }
    // a 1.5 m gap at the gate (nearest point on the line)
    const [a, b] = [f.pts[0]!, f.pts[f.pts.length - 1]!];
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    const L = Math.hypot(dx, dz);
    const u = Math.max(0.8, Math.min(L - 0.8, ((f.gate[0] - a[0]) * dx + (f.gate[1] - a[1]) * dz) / L));
    const P = (s: number): Pt => [a[0] + (dx * s) / L, a[1] + (dz * s) / L];
    if (u - 0.75 > 0.3) out.push({ id: `quad-fence-${i}a`, tags, pts: [a, P(u - 0.75)], closed: false });
    if (L - u - 0.75 > 0.3) out.push({ id: `quad-fence-${i}b`, tags, pts: [P(u + 0.75), b], closed: false });
  });
  return out;
}

export interface QuadResult {
  data: QuadData;
  /** the courtyards (the footprint's holes) */
  courts: Ring[];
  /** courtyard trees: LiDAR canopy peaks */
  trees: Pt[];
  /** the balcony's ring, its top, and its edges onto the Lower Quad (for the terrain edit) */
  balcony?: { ring: Ring; top: number; front: [Pt, Pt][] };
}

export function quadExtract(o: { fp: Poly; osm: OsmData; lidar: Lidar | null; cfg: QuadCfg; log: (s: string) => void }): QuadResult {
  const { osm, lidar, cfg, log } = o;
  const fp = orient(o.fp);
  const FP: MultiPoly = [fp];
  const courts = fp.slice(1);

  // ---- houses: OSM buildings inside the footprint, by name (Baldwin is two ways)
  const byName = new Map<string, Poly[]>();
  for (const a of osm.areas) {
    const t = a.tags;
    if (!t.building || !t.name || !a.poly[0]?.[0]) continue;
    if (!pointInPoly(ringCentroid(a.poly[0][0]), fp)) continue;
    byName.set(t.name, [...(byName.get(t.name) ?? []), a.poly[0]]);
  }
  const names = [...byName.keys()];
  const raw: MultiPoly[] = names.map((n) => union(byName.get(n)!));
  const pieces: MultiPoly[] = [];
  let taken: MultiPoly = [];
  names.forEach((_, i) => {
    let p = intersect(union(raw[i]!.map((poly) => bufferPolygon(poly, 1.8)).flat()), FP);
    const others = raw.filter((_, j) => j !== i).flat();
    p = difference(p, union(others));
    if (taken.length) p = difference(p, taken);
    pieces.push(p);
    taken = union([...taken, ...p]);
  });
  // what nobody reached goes to the nearest house
  let left = 0;
  for (const poly of difference(FP, taken)) {
    const a = multiArea([poly]);
    if (a < 0.3) continue;
    const c = ringCentroid(poly[0]!);
    let best = -1;
    let bd = Infinity;
    pieces.forEach((pc, k) => {
      for (const pp of pc) {
        const d = ringDist(c, pp[0]!);
        if (d < bd) {
          bd = d;
          best = k;
        }
      }
    });
    if (best >= 0) {
      pieces[best] = union([...pieces[best]!, poly]);
      left += a;
    }
  }

  const houses: QuadHouse[] = names.map((name, i) => ({
    name,
    rings: pieces[i]!
      .map((poly) => cleanRing(poly[0]!, 0.3, 0.004))
      .filter((r): r is Ring => !!r && Math.abs(signedArea(r)) > 2)
      .map((r) => despike(signedArea(r) > 0 ? r : r.slice().reverse())),
    nb: [],
    eave: 0,
    ridge: 0,
    roof: 1,
  }));

  // ---- every edge: outside (-1) or the neighbour across it. Probed every metre, 35 cm out, and
  // split where that changes.
  const owner = (p: Pt, self: number): number => {
    if (!pointInPoly(p, fp)) return -1;
    let best = -1;
    let bd = 1.2;
    houses.forEach((h, k) => {
      if (k === self) return;
      for (const r of h.rings) {
        if (pointInRing(p, r)) {
          best = k;
          bd = 0;
          return;
        }
        if (bd > 0) {
          const d = ringDist(p, r);
          if (d < bd) {
            bd = d;
            best = k;
          }
        }
      }
    });
    return best;
  };
  houses.forEach((h, k) => {
    h.rings = h.rings.map((r) => {
      const out: Ring = [];
      const lab: number[] = [];
      for (let i = 0; i < r.length; i++) {
        const a = r[i]!;
        const b = r[(i + 1) % r.length]!;
        const dx = b[0] - a[0];
        const dz = b[1] - a[1];
        const L = Math.hypot(dx, dz);
        const nx = dz / L;
        const nz = -dx / L;
        const n = Math.max(1, Math.ceil(L / 1.0));
        let prev = -2;
        for (let s = 0; s < n; s++) {
          const t = (s + 0.5) / n;
          const l = owner([a[0] + dx * t + nx * 0.35, a[1] + dz * t + nz * 0.35], k);
          if (l !== prev) {
            out.push(s === 0 ? a : [a[0] + (dx * s) / n, a[1] + (dz * s) / n]);
            lab.push(l);
            prev = l;
          }
        }
      }
      h.nb.push(lab);
      return out;
    });
  });

  // ---- heights from the LiDAR's top surface
  const topAt = (x: number, z: number) => {
    if (!lidar) return NaN;
    const i = Math.floor((x - lidar.x0) / lidar.cell);
    const j = Math.floor((z - lidar.z0) / lidar.cell);
    return i < 0 || j < 0 || i >= lidar.w || j >= lidar.h ? NaN : lidar.top[j * lidar.w + i]!;
  };
  const groundAt = (x: number, z: number) => {
    if (!lidar) return NaN;
    const i = Math.floor((x - lidar.x0) / lidar.cell);
    const j = Math.floor((z - lidar.z0) / lidar.cell);
    return i < 0 || j < 0 || i >= lidar.w || j >= lidar.h ? NaN : lidar.ground[j * lidar.w + i]!;
  };
  const cell = lidar?.cell ?? 1;
  const tops: number[][] = houses.map((h) => {
    const v: number[] = [];
    const eaves: number[] = [];
    for (let ri = 0; ri < h.rings.length; ri++) {
      const r = h.rings[ri]!;
      const ext: [Pt, Pt][] = [];
      r.forEach((a, i) => h.nb[ri]![i] === -1 && ext.push([a, r[(i + 1) % r.length]!]));
      let x0 = Infinity;
      let x1 = -Infinity;
      let z0 = Infinity;
      let z1 = -Infinity;
      for (const [x, z] of r) {
        x0 = Math.min(x0, x);
        x1 = Math.max(x1, x);
        z0 = Math.min(z0, z);
        z1 = Math.max(z1, z);
      }
      for (let z = z0 + cell / 2; z < z1; z += cell)
        for (let x = x0 + cell / 2; x < x1; x += cell) {
          if (!pointInRing([x, z], r)) continue;
          const t = topAt(x, z);
          if (!Number.isFinite(t)) continue;
          v.push(t);
          let d = Infinity;
          for (const [a, b] of ext) d = Math.min(d, segDist([x, z], a, b));
          if (d >= 0.3 && d <= 1.5) eaves.push(t);
        }
    }
    // flat: the edges are as high as the top; a plateau (the top 40% within 60 cm) slopes up to a
    // flat top; otherwise it's pitched to a ridge (the 95th percentile: nearly the ridge line)
    const eave = q(eaves, 0.4);
    const p50 = q(v, 0.5);
    const p75 = q(v, 0.75);
    const p90 = q(v, 0.9);
    const p95 = q(v, 0.95);
    if (!Number.isFinite(eave) || p95 - eave < 1.2) {
      h.roof = 0;
      h.eave = h.ridge = +p75.toFixed(2);
    } else if (p90 - p50 < 0.6) {
      h.roof = 2;
      h.eave = +eave.toFixed(2);
      h.ridge = +p75.toFixed(2);
    } else {
      h.roof = 1;
      h.eave = +eave.toFixed(2);
      h.ridge = +Math.min(p95, eave + 6.5).toFixed(2);
    }
    const tower = cfg.towers?.[h.name];
    if (tower) {
      h.tower = tower;
      h.top = +q(v, 0.9).toFixed(2);
    }
    return v;
  });
  // the gate towers: the range carries on behind them at its neighbours' height (the tower
  // builders draw the towers); Provost Tower is a flat-topped tower over its own share
  houses.forEach((h, k) => {
    if (h.tower === 'memorial') {
      const nbs = [...new Set(h.nb.flat().filter((x) => x >= 0 && !houses[x]!.tower))].map((x) => houses[x]!);
      if (nbs.length) {
        h.eave = +(nbs.reduce((s, x) => s + x.eave, 0) / nbs.length).toFixed(2);
        h.ridge = +(nbs.reduce((s, x) => s + x.ridge, 0) / nbs.length).toFixed(2);
        h.roof = nbs.some((x) => x.roof === 1) ? 1 : nbs[0]!.roof;
      }
    } else if (h.tower === 'provost') {
      h.roof = 0;
      h.eave = h.ridge = +q(tops[k]!, 0.8).toFixed(2);
    }
  });

  // ---- passages: OSM footways through the houses (tunnel / building_passage), plus quad.json's
  const lines: { name?: string; pts: Pt[] }[] = [
    ...osm.lines.filter((l) => l.tags.highway && /^(yes|building_passage)$/.test(l.tags.tunnel ?? '')).map((l) => ({ name: l.tags.name, pts: l.pts })),
    ...(cfg.passages ?? []),
  ];
  const passages: QuadPassage[] = [];
  const def = cfg.arches?.default ?? { w: 3, h: 3.7 };
  for (const l of lines) {
    const a0 = l.pts[0]!;
    const b0 = l.pts[l.pts.length - 1]!;
    const mid: Pt = [(a0[0] + b0[0]) / 2, (a0[1] + b0[1]) / 2];
    if (!pointInPoly(mid, fp) && ringDist(mid, fp[0]!) > 15) continue;
    const L = Math.hypot(b0[0] - a0[0], b0[1] - a0[1]);
    if (L < 0.5) continue;
    const dx = (b0[0] - a0[0]) / L;
    const dz = (b0[1] - a0[1]) / L;
    const A: Pt = [a0[0] - dx * 12, a0[1] - dz * 12];
    const B: Pt = [b0[0] + dx * 12, b0[1] + dz * 12];
    const ts: number[] = [];
    for (const r of fp)
      for (let i = 0; i < r.length; i++) {
        const x = segIntersect(A, B, r[i]!, r[(i + 1) % r.length]!);
        if (x) ts.push((x[0] - A[0]) * dx + (x[1] - A[1]) * dz);
      }
    ts.sort((p, s) => p - s);
    let best: { a: Pt; b: Pt; d: number } | null = null;
    for (let k = 1; k < ts.length; k++) {
      const ta = ts[k - 1]!;
      const tb = ts[k]!;
      if (tb - ta < 1) continue;
      const m: Pt = [A[0] + dx * (ta + tb) * 0.5, A[1] + dz * (ta + tb) * 0.5];
      if (!pointInPoly(m, fp)) continue;
      const d = Math.hypot(m[0] - mid[0], m[1] - mid[1]);
      if (!best || d < best.d) best = { a: [A[0] + dx * ta, A[1] + dz * ta], b: [A[0] + dx * tb, A[1] + dz * tb], d };
    }
    if (!best || best.d > 12) continue;
    const m: Pt = [(best.a[0] + best.b[0]) / 2, (best.a[1] + best.b[1]) / 2];
    const house = houses.find((h) => h.rings.some((r) => pointInRing(m, r)));
    const name = l.name ?? `${house?.name ?? 'Quad'} passage`;
    const arch = cfg.arches?.[name] ?? def;
    const r2 = (p: Pt): [number, number] => [+p[0].toFixed(2), +p[1].toFixed(2)];
    passages.push({ name, a: r2(best.a), b: r2(best.b), w: arch.w, h: arch.h, ...(arch.tower ? { tower: arch.tower } : {}) });
  }

  // ---- the Junior Balcony: McClelland Hall's flat roof
  let balconyOut: QuadResult['balcony'];
  let balcony: QuadData['balcony'];
  const bi = cfg.balcony ? houses.findIndex((h) => h.name === cfg.balcony!.osm) : -1;
  if (bi >= 0) {
    const h = houses[bi]!;
    h.roof = 0;
    h.eave = h.ridge = +q(tops[bi]!, 0.4).toFixed(2);
    const ring = h.rings[0]!;
    const front: [Pt, Pt][] = [];
    ring.forEach((a, i) => {
      if (h.nb[0]![i] !== -1) return;
      const b = ring[(i + 1) % ring.length]!;
      const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const p: Pt = [(a[0] + b[0]) / 2 + ((b[1] - a[1]) / L) * 3, (a[1] + b[1]) / 2 - ((b[0] - a[0]) / L) * 3];
      if (L > 4 && courts.some((c) => pointInRing(p, c))) front.push([a, b]);
    });
    balcony = { house: bi, gaps: cfg.balcony!.gaps };
    balconyOut = { ring, top: h.eave, front };
  }

  // ---- courtyard trees: canopy peaks at least 6 m over the ground, 2.5 m clear of the walls
  const trees: Pt[] = [];
  if (lidar) {
    for (const c of courts) {
      const cand: { p: Pt; h: number }[] = [];
      let x0 = Infinity;
      let x1 = -Infinity;
      let z0 = Infinity;
      let z1 = -Infinity;
      for (const [x, z] of c) {
        x0 = Math.min(x0, x);
        x1 = Math.max(x1, x);
        z0 = Math.min(z0, z);
        z1 = Math.max(z1, z);
      }
      for (let z = z0 + 0.5; z < z1; z += 1)
        for (let x = x0 + 0.5; x < x1; x += 1) {
          if (!pointInRing([x, z], c) || ringDist([x, z], c) < 2.5) continue;
          const t = topAt(x, z);
          const g = groundAt(x, z);
          if (!Number.isFinite(t)) continue;
          const hh = t - (Number.isFinite(g) ? g : NaN);
          if (hh >= 6) cand.push({ p: [x, z], h: hh });
        }
      cand.sort((p, s) => s.h - p.h);
      const kept: Pt[] = [];
      for (const cc of cand) if (kept.every((k) => Math.hypot(k[0] - cc.p[0], k[1] - cc.p[1]) > 5.5)) kept.push(cc.p);
      trees.push(...kept);
    }
  }

  log(
    `quad: ${houses.length} houses (${houses.filter((h) => h.roof === 0).length} flat, ${houses.filter((h) => h.roof === 2).length} flat-topped), ${passages.length} passages [${passages.map((p) => p.name).join('; ')}], ${left.toFixed(0)} m2 shared out, ${trees.length} courtyard trees${balcony ? `, balcony at y ${houses[balcony.house]!.eave}` : ''}`,
  );
  return { data: { houses, passages, ...(balcony ? { balcony } : {}) }, courts, trees, balcony: balconyOut };
}
