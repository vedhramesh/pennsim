// Pure 2D geometry for the Quad's roofs (src/hero/quad.ts): a weighted inset of each house's outline.
export type P2 = [number, number];

export const area = (r: P2[]) => {
  let a = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += r[j]![0] * r[i]![1] - r[i]![0] * r[j]![1];
  return a / 2;
};
export function segDist(p: P2, a: P2, b: P2): number {
  const dx = b[0] - a[0];
  const dz = b[1] - a[1];
  const l2 = dx * dx + dz * dz || 1e-9;
  const u = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / l2));
  return Math.hypot(p[0] - a[0] - dx * u, p[1] - a[1] - dz * u);
}
function inRing(p: P2, r: P2[]): boolean {
  let c = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [xi, zi] = r[i]!;
    const [xj, zj] = r[j]!;
    if (zi > p[1] !== zj > p[1] && p[0] < ((xj - xi) * (p[1] - zi)) / (zj - zi) + xi) c = !c;
  }
  return c;
}
function crosses(a: P2, b: P2, c: P2, d: P2): boolean {
  const o = (p: P2, q: P2, r: P2) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const d1 = o(c, d, a);
  const d2 = o(c, d, b);
  const d3 = o(a, b, c);
  const d4 = o(a, b, d);
  return ((d1 > 1e-6 && d2 < -1e-6) || (d1 < -1e-6 && d2 > 1e-6)) && ((d3 > 1e-6 && d4 < -1e-6) || (d3 < -1e-6 && d4 > 1e-6));
}

// ---------------------------------------------------------------- roofs: a weighted inset
// Each edge with weight 1 (an outside wall) moves in by d, weight 0 (a party wall, a gable end)
// stays put. The slopes run from the walls at the eave to the moved ring at the ridge.
export function inset(r: P2[], w: number[], d: number): P2[] {
  const n = r.length;
  const out: P2[] = [];
  for (let i = 0; i < n; i++) {
    const p = (i - 1 + n) % n;
    const a0 = r[p]!;
    const a1 = r[i]!;
    const b1 = r[(i + 1) % n]!;
    const la = Math.hypot(a1[0] - a0[0], a1[1] - a0[1]) || 1;
    const lb = Math.hypot(b1[0] - a1[0], b1[1] - a1[1]) || 1;
    const ta: P2 = [(a1[0] - a0[0]) / la, (a1[1] - a0[1]) / la];
    const tb: P2 = [(b1[0] - a1[0]) / lb, (b1[1] - a1[1]) / lb];
    // inward normal of a positive ring: (-tz, tx)
    const pa: P2 = [a1[0] - ta[1] * w[p]! * d, a1[1] + ta[0] * w[p]! * d];
    const pb: P2 = [a1[0] - tb[1] * w[i]! * d, a1[1] + tb[0] * w[i]! * d];
    const cr = ta[0] * tb[1] - ta[1] * tb[0];
    const dot = ta[0] * tb[0] + ta[1] * tb[1];
    // nearly in line: with different weights the offset lines would meet far off, so the corner
    // goes on the moved edge's line instead (a short slant joins them)
    if (dot > 0 && (Math.abs(cr) < 0.03 || (w[p] !== w[i] && Math.abs(cr) < 0.45))) {
      out.push(w[p]! > w[i]! ? pa : pb);
      continue;
    }
    const s = ((pb[0] - pa[0]) * tb[1] - (pb[1] - pa[1]) * tb[0]) / cr;
    out.push([pa[0] + ta[0] * s, pa[1] + ta[1] * s]);
  }
  return out;
}
export function insetOk(r: P2[], q: P2[]): boolean {
  if (area(q) <= 1e-3) return false;
  for (const p of q) {
    if (inRing(p, r)) continue;
    let d = Infinity;
    for (let i = 0; i < r.length; i++) d = Math.min(d, segDist(p, r[i]!, r[(i + 1) % r.length]!));
    if (d > 0.05) return false;
  }
  const n = q.length;
  for (let i = 0; i < n; i++)
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      if (crosses(q[i]!, q[(i + 1) % n]!, q[j]!, q[(j + 1) % n]!)) return false;
    }
  return true;
}
/** The deepest valid inset up to dMax (a pitched roof's goes nearly to its ridge line). */
export function bestInset(r: P2[], w: number[], dMax: number): { d: number; q: P2[] } {
  let q = inset(r, w, dMax);
  if (insetOk(r, q)) return { d: dMax, q };
  let lo = 0;
  let hi = dMax;
  for (let k = 0; k < 16; k++) {
    const m = (lo + hi) / 2;
    if (insetOk(r, inset(r, w, m))) lo = m;
    else hi = m;
  }
  q = inset(r, w, lo);
  return { d: lo, q };
}


/** Drop spikes (a vertex the outline doubles back at) and slivers of edge. */
export function despike(r: P2[], lab: number[]): { r: P2[]; lab: number[] } {
  let R = r.slice();
  let Lb = lab.slice();
  for (let guard = 0; guard < 50 && R.length > 3; guard++) {
    let hit = -1;
    const n = R.length;
    for (let i = 0; i < n && hit < 0; i++) {
      const a = R[(i - 1 + n) % n]!;
      const b = R[i]!;
      const c = R[(i + 1) % n]!;
      const l1 = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const l2 = Math.hypot(c[0] - b[0], c[1] - b[1]);
      if (l1 < 0.25) hit = i;
      else if (l2 > 1e-6 && ((b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1])) / (l1 * l2) < -0.8) hit = i;
    }
    if (hit < 0) break;
    // the merged edge keeps the label of the edge before the dropped vertex
    R.splice(hit, 1);
    Lb.splice(hit, 1);
  }
  return { r: R, lab: Lb };
}

/**
 * Simplify an outline for its roof: Douglas-Peucker (tol m) within each run of edges with the
 * same label (outside wall, or party wall with the same neighbour), keeping the runs' ends.
 */
export function simplifyRuns(r0: P2[], lab0: number[], tol: number, minRun = 1.5): { r: P2[]; lab: number[] } {
  const { r, lab } = despike(r0, lab0);
  const n = r.length;
  // runs shorter than minRun take the label of the run before them (a neighbour that barely touches)
  for (let pass = 0; pass < 3; pass++)
    for (let i = 0; i < n; i++) {
      if (lab[i] === lab[(i - 1 + n) % n]) continue;
      let len = 0;
      let j = i;
      do {
        len += Math.hypot(r[(j + 1) % n]![0] - r[j]![0], r[(j + 1) % n]![1] - r[j]![1]);
        j = (j + 1) % n;
      } while (j !== i && lab[j] === lab[i]);
      if (len >= minRun) continue;
      const L = lab[(i - 1 + n) % n]!;
      for (let k = i; k !== j; k = (k + 1) % n) lab[k] = L;
    }
  let s = 0;
  while (s < n && lab[s] === lab[(s - 1 + n) % n]) s++;
  if (s === n) s = 0;
  const outR: P2[] = [];
  const outL: number[] = [];
  let i = s;
  let done = 0;
  while (done < n) {
    const L = lab[i]!;
    const run: P2[] = [r[i]!];
    let j = i;
    do {
      j = (j + 1) % n;
      run.push(r[j]!);
      done++;
    } while (done < n && lab[j] === L);
    const keep = dp(run, tol);
    for (let k = 0; k < keep.length - 1; k++) {
      outR.push(keep[k]!);
      outL.push(L);
    }
    i = j;
  }
  return outR.length >= 3 ? despike(outR, outL) : { r, lab };
}
function dp(pts: P2[], tol: number): P2[] {
  if (pts.length <= 2) return pts;
  const a = pts[0]!;
  const b = pts[pts.length - 1]!;
  let best = -1;
  let bd = 0;
  for (let k = 1; k < pts.length - 1; k++) {
    const d = segDist(pts[k]!, a, b);
    if (d > bd) {
      bd = d;
      best = k;
    }
  }
  if (bd <= tol) return [a, b];
  const l = dp(pts.slice(0, best + 1), tol);
  return [...l.slice(0, -1), ...dp(pts.slice(best), tol)];
}
