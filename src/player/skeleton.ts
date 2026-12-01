// The player's skeleton: bind pose for a 1.78 m adult man (anthropometric proportions after
// Winter, "Biomechanics and Motor Control of Human Movement": hip joint ~0.52 H, knee ~0.285 H,
// shoulder ~0.818 H, elbow ~0.63 H, wrist ~0.485 H, biacromial ~0.23 H between joint centres).
// The model faces +z; its left is +x; feet on y = 0. Shared by the mocap retarget tool
// (tools/mocap.ts) and the runtime (Human.ts), so their bind poses always agree.

export type V3 = [number, number, number];

export const BONE_NAMES = [
  'hips',
  'spine',
  'chest',
  'neck',
  'head',
  'shoulderL',
  'upperArmL',
  'foreArmL',
  'handL',
  'shoulderR',
  'upperArmR',
  'foreArmR',
  'handR',
  'thighL',
  'shinL',
  'footL',
  'toeL',
  'thighR',
  'shinR',
  'footR',
  'toeR',
] as const;
export type BoneName = (typeof BONE_NAMES)[number];
export const BI = Object.fromEntries(BONE_NAMES.map((n, i) => [n, i])) as Record<BoneName, number>;

export const PARENT: number[] = [-1, 0, 1, 2, 3, 2, 5, 6, 7, 2, 9, 10, 11, 0, 13, 14, 15, 0, 17, 18, 19];

const L = {
  hips: [0, 0.97, -0.01] as V3,
  spine: [0, 1.065, -0.025] as V3,
  chest: [0, 1.25, -0.03] as V3,
  neck: [0, 1.488, -0.045] as V3,
  head: [0, 1.598, -0.022] as V3,
  headTop: [0, 1.78, -0.005] as V3,
  shoulderL: [0.035, 1.44, -0.035] as V3,
  upperArmL: [0.176, 1.415, -0.045] as V3,
  foreArmL: [0.204, 1.11, -0.06] as V3,
  handL: [0.222, 0.855, -0.035] as V3,
  fingerL: [0.23, 0.672, -0.012] as V3,
  thighL: [0.088, 0.925, 0.0] as V3,
  shinL: [0.098, 0.505, 0.012] as V3,
  footL: [0.105, 0.083, -0.022] as V3,
  toeL: [0.112, 0.022, 0.128] as V3,
  toeEndL: [0.114, 0.018, 0.2] as V3,
};
const M = (v: V3): V3 => [-v[0], v[1], v[2]];

/** Bind-pose world position of each bone's origin (joint), in BONE_NAMES order. */
export const BIND: V3[] = [
  L.hips,
  L.spine,
  L.chest,
  L.neck,
  L.head,
  L.shoulderL,
  L.upperArmL,
  L.foreArmL,
  L.handL,
  M(L.shoulderL),
  M(L.upperArmL),
  M(L.foreArmL),
  M(L.handL),
  L.thighL,
  L.shinL,
  L.footL,
  L.toeL,
  M(L.thighL),
  M(L.shinL),
  M(L.footL),
  M(L.toeL),
];

/** Where each bone points to in the bind pose (its child joint, or an end point). */
export const BIND_TIP: V3[] = [
  [0, 1.065, -0.025], // hips -> spine
  L.chest,
  L.neck,
  L.head,
  L.headTop,
  L.upperArmL,
  L.foreArmL,
  L.handL,
  L.fingerL,
  M(L.upperArmL),
  M(L.foreArmL),
  M(L.handL),
  M(L.fingerL),
  L.shinL,
  L.footL,
  L.toeL,
  L.toeEndL,
  M(L.shinL),
  M(L.footL),
  M(L.toeL),
  M(L.toeEndL),
];

/** Extra named points for the mesh builder. */
export const LANDMARK = L;
export const mirrorX = M;

/** Leg length (hip joint -> knee -> ankle) of this skeleton, m. */
export const LEG_LENGTH = (() => {
  const d = (a: V3, b: V3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  return d(L.thighL, L.shinL) + d(L.shinL, L.footL);
})();
