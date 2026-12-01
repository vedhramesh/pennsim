// Grass you can see the depth of: clumps of blades scattered over lawns around the player
// (out to ~16 m, fading at the edge), swaying a little. Rebuilt as you move between 4 m cells.
import * as THREE from 'three';
import { GROUND } from '../../shared/format';
import { SHADOW, U } from '../render/materials';
import { groundAt, groundTypeAt, onDeck, surfaceAt } from './terrain';

const CELL = 4;
const RADIUS = 16;
const PER_M2 = 3;
const MAX = Math.ceil(Math.PI * (RADIUS + CELL) ** 2 * PER_M2);

function clumpGeometry(): THREE.BufferGeometry {
  const pos: number[] = [];
  const tip: number[] = [];
  let seed = 7;
  const r = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  for (let b = 0; b < 14; b++) {
    const a = r() * Math.PI * 2;
    const d = Math.sqrt(r()) * 0.26;
    const x = Math.cos(a) * d;
    const z = Math.sin(a) * d;
    // a mown lawn: blades ~3-5 cm
    const h = 0.03 + r() * 0.022;
    const w = 0.007 + r() * 0.006;
    const face = r() * Math.PI;
    const fx = Math.cos(face) * w;
    const fz = Math.sin(face) * w;
    const lean = 0.006 + r() * 0.012;
    const lx = Math.cos(a) * lean;
    const lz = Math.sin(a) * lean;
    pos.push(x - fx, 0, z - fz, x + fx, 0, z + fz, x + lx, h, z + lz);
    tip.push(0, 0, 1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aTip', new THREE.Float32BufferAttribute(tip.flatMap((t) => [t]), 1));
  return g;
}

function material(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { ...U, uCenter: { value: new THREE.Vector2() }, uRadius: { value: RADIUS } },
    vertexShader: /* glsl */ `
      uniform vec3 uSunDir; uniform vec3 uSunColor; uniform vec3 uSkyAmb; uniform vec3 uGroundAmb;
      uniform float uTime; uniform vec2 uCenter; uniform float uRadius;
      attribute float aTip;
      varying vec3 vColor; varying vec3 vWorld; varying vec3 vSunC;
      float hsh(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
      void main() {
        vec3 o = vec3(instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2]);
        float h = hsh(o.xz);
        float fade = 1.0 - smoothstep(uRadius - 5.0, uRadius, distance(o.xz, uCenter));
        vec3 p = position * vec3(1.0, fade * (0.8 + 0.45 * h), 1.0);
        vec4 wp = instanceMatrix * vec4(p, 1.0);
        float sw = sin(uTime * 1.7 + h * 6.28 + wp.x * 0.3) * 0.006 * aTip;
        wp.x += sw;
        wp.z += sw * 0.6;
        wp = modelMatrix * wp;
        vWorld = wp.xyz;
        vec3 base = mix(vec3(0.2, 0.29, 0.12), vec3(0.27, 0.3, 0.14), h);
        vec3 tipC = mix(vec3(0.36, 0.5, 0.2), vec3(0.46, 0.52, 0.24), step(0.85, fract(h * 7.3)));
        vColor = mix(base, tipC, aTip);
        float ndl = max(dot(normalize(vec3(0.0, 1.0, 0.0)), uSunDir), 0.0);
        vSunC = vColor * uSunColor * ndl * 0.8;
        vColor *= mix(uGroundAmb, uSkyAmb, 0.7) + uSunColor * ndl * 0.8;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uFogColor; uniform float uFogNear; uniform float uFogFar; uniform vec3 uSunDir;
      ${SHADOW}
      varying vec3 vColor; varying vec3 vWorld; varying vec3 vSunC;
      void main() {
        float d = length(vWorld - cameraPosition);
        float sh = uShadowOn > 0.5 ? shadowRaw(vWorld, vec3(0.0, 1.0, 0.0), max(uSunDir.y, 0.05)) : 1.0;
        vec3 c = (vColor - vSunC * (1.0 - sh)) * aoAt(vWorld);
        gl_FragColor = vec4(mix(c, uFogColor, clamp((d - uFogNear) / (uFogFar - uFogNear), 0.0, 1.0)), 1.0);
      }
    `,
    side: THREE.DoubleSide,
  });
}

export class GrassField {
  readonly mesh: THREE.InstancedMesh;
  private cx = NaN;
  private cz = NaN;
  private stamp = -1;
  private mat: THREE.ShaderMaterial;

  constructor() {
    this.mat = material();
    this.mesh = new THREE.InstancedMesh(clumpGeometry(), this.mat, MAX);
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    this.mesh.name = 'grass';
  }

  /** Call every frame; `stamp` should change whenever chunks load (new lawns to fill). */
  update(x: number, z: number, stamp: number): void {
    (this.mat.uniforms.uCenter!.value as THREE.Vector2).set(x, z);
    const cx = Math.floor(x / CELL);
    const cz = Math.floor(z / CELL);
    if (cx === this.cx && cz === this.cz && stamp === this.stamp) return;
    this.cx = cx;
    this.cz = cz;
    this.stamp = stamp;
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0);
    const p = new THREE.Vector3();
    const s = new THREE.Vector3(1, 1, 1);
    let n = 0;
    const rc = Math.ceil(RADIUS / CELL);
    for (let j = cz - rc; j <= cz + rc; j++)
      for (let i = cx - rc; i <= cx + rc; i++) {
        const mx = (i + 0.5) * CELL;
        const mz = (j + 0.5) * CELL;
        if (Math.hypot(mx - x, mz - z) > RADIUS + CELL) continue;
        // the same clumps every time this cell is filled
        let seed = ((i * 73856093) ^ (j * 19349663)) >>> 0 || 1;
        const r = () => {
          seed = (seed * 16807) % 2147483647;
          return seed / 2147483647;
        };
        const count = Math.round(CELL * CELL * PER_M2);
        for (let k = 0; k < count && n < MAX; k++) {
          const px = i * CELL + r() * CELL;
          const pz = j * CELL + r() * CELL;
          const rot = r() * Math.PI * 2;
          const sc = 0.75 + r() * 0.6;
          if (groundTypeAt(px, pz) !== GROUND.grass) continue;
          // no lawn on top of the bridge deck or its ramps (the mask under them says grass)
          if (onDeck(px, pz)) continue;
          p.set(px, surfaceAt(px, pz, groundAt(px, pz)) + 0.005, pz);
          q.setFromAxisAngle(up, rot);
          s.set(sc, sc, sc);
          this.mesh.setMatrixAt(n++, m.compose(p, q, s));
        }
      }
    this.mesh.count = n;
    this.mesh.instanceMatrix.needsUpdate = true;
  }
}
