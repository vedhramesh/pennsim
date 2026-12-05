// Typed view over a decoded chunk bundle.
import type { Bundle, ChunkMeta } from '../../shared/format';

export interface BuildingPart {
  building: number;
  rings: [number, number][][];
  height: number;
  minH: number;
  floorH: number;
  preset: number;
  flags: number;
  roof: number;
  roofH: number;
  tint: number;
  mix: Uint8Array | null;
  /** row in the photo facade table, or -1 */
  fac: number;
}

export class ChunkData {
  readonly meta: ChunkMeta;
  readonly parts: BuildingPart[] = [];
  readonly ground: { xz: Float32Array; type: Uint8Array; idx: Uint32Array };
  readonly props: { xz: Float32Array; kind: Uint8Array; scale: Uint8Array; rot: Uint8Array };
  readonly walks: { start: Uint32Array; xz: Float32Array; u: Float32Array; half: Float32Array; style: Uint8Array; coff: Float32Array | null; pock: Float32Array | null } | null;
  readonly barriers: { start: Uint32Array; xz: Float32Array; kind: Uint8Array; h: Float32Array } | null;
  readonly stairs: { start: Uint32Array; xz: Float32Array; info: Float32Array } | null;
  readonly marks: { q: Float32Array; kind: Uint8Array } | null;
  /** x, z, facing angle, width, ground y, style (0 masonry double door, 1 glass/metal, 2 rowhouse), height override, rise (steps up to the sill) */
  readonly doors: Float32Array | null;
  /** parked cars: x, z, heading */
  readonly parked: Float32Array | null;

  constructor(b: Bundle<ChunkMeta>) {
    this.meta = b.meta;
    const a = b.arrays as Record<string, any>;
    const pB: Uint32Array = a.bp_building;
    const pRS: Uint32Array = a.bp_ringStart;
    const rVS: Uint32Array = a.br_vertStart;
    const xz: Float32Array = a.bv_xz;
    for (let p = 0; p < pB.length; p++) {
      const rings: [number, number][][] = [];
      for (let r = pRS[p]!; r < pRS[p + 1]!; r++) {
        const ring: [number, number][] = [];
        for (let v = rVS[r]!; v < rVS[r + 1]!; v++) ring.push([xz[v * 2]!, xz[v * 2 + 1]!]);
        rings.push(ring);
      }
      this.parts.push({
        building: pB[p]!,
        rings,
        height: a.bp_height[p],
        minH: a.bp_min[p],
        floorH: a.bp_floor[p],
        preset: a.bp_preset[p],
        flags: a.bp_flags[p],
        roof: a.bp_roof?.[p] ?? 0,
        roofH: a.bp_roofH?.[p] ?? 0,
        tint: a.bp_tint && a.bp_tint[p] !== 0xffffffff ? a.bp_tint[p] : -1,
        mix: a.bp_mix ? (a.bp_mix as Uint8Array).subarray(p * 4, p * 4 + 4) : null,
        fac: a.bp_fac ? (a.bp_fac as Int16Array)[p]! : -1,
      });
    }
    this.ground = { xz: a.g_xz, type: a.g_type, idx: a.g_idx };
    this.props = { xz: a.pr_xz, kind: a.pr_kind, scale: a.pr_scale, rot: a.pr_rot };
    this.walks = a.wk_start ? { start: a.wk_start, xz: a.wk_xz, u: a.wk_u, half: a.wk_half, style: a.wk_style, coff: a.wk_coff ?? null, pock: a.wk_pock ?? null } : null;
    this.barriers = a.bl_start ? { start: a.bl_start, xz: a.bl_xz, kind: a.bl_kind, h: a.bl_h } : null;
    this.stairs = a.st_start ? { start: a.st_start, xz: a.st_xz, info: a.st_info } : null;
    this.marks = a.mk_q ? { q: a.mk_q, kind: a.mk_kind } : null;
    this.doors = a.dr && a.dr.length ? (a.dr as Float32Array) : null;
    this.parked = a.pk && a.pk.length ? (a.pk as Float32Array) : null;
  }
}
