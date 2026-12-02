// Rain (R). Only on your own screen (in multiplayer everyone has their own weather).
//   - the sky clouds over (TimeOfDay.overcast): the sun goes, the light goes grey and soft, the fog
//     comes in closer
//   - rain streaks: ~9000 drops (4000 on phones) in a box round the camera, fixed in the world as you
//     move, falling and slanting a little in the wind; all moved on the GPU
//   - splashes: little rings popping up on the paving round you
//   - the ground: paving goes dark and shiny over ~8 s, walls a shade darker; puddles fill the low
//     spots over ~15 s (data/puddles.bin, the build's map of where water would stand; loaded the
//     first time it rains) with rain rings on them. When it stops they take a minute or so to go.
// The levels (U.uRain / uWet / uPuddle) are read by the ground, walk, building, tree and sky shaders.
import * as THREE from 'three';
import type { Manifest } from '../../shared/format';
import { U } from '../render/materials';
import { fetchBundle } from './loader';

const BOX = 44; // the rain box's width (m), centred on the camera
const H = 26; // and height
const SPEED = 9.5; // m/s, a steady rain's drops

export class Weather {
  /** raining (what R toggles) */
  on = false;
  /** how hard it's raining now, how wet everything is, how full the puddles are, how overcast (0..1) */
  rain = 0;
  wet = 0;
  puddle = 0;
  sky = 0;
  readonly group = new THREE.Group();
  private streaks: THREE.Mesh;
  private splashes: THREE.Mesh;
  private sC: THREE.BufferAttribute;
  private sB: THREE.BufferAttribute;
  private readonly nSplash: number;
  private nextSplash = 0;
  private splashAcc = 0;
  private puddlesAsked = false;
  private readonly wind = new THREE.Vector3(1.3, 0, 0.5);
  private readonly windU: { value: THREE.Vector3 };

  constructor(
    private readonly manifest: Manifest,
    mobile: boolean,
  ) {
    this.windU = { value: this.wind };
    this.streaks = this.makeStreaks(mobile ? 4000 : 9000);
    this.nSplash = mobile ? 140 : 320;
    const s = this.makeSplashes(this.nSplash);
    this.splashes = s.mesh;
    this.sC = s.c;
    this.sB = s.b;
    this.group.add(this.streaks, this.splashes);
    this.group.visible = false;
  }

  toggle(): boolean {
    this.set(!this.on);
    return this.on;
  }

  set(on: boolean): void {
    this.on = on;
    if (on && !this.puddlesAsked) {
      this.puddlesAsked = true;
      void this.loadPuddles();
    }
  }

  /** Is it raining enough that people put their umbrellas up / run for it? */
  get raining(): boolean {
    return this.rain > 0.5;
  }

  /**
   * Once a frame. `surface(x, z)`: the walkable surface's height where a splash would land on
   * paving (or a bridge deck), or null where it wouldn't show (grass, beds).
   */
  update(dt: number, cam: THREE.Vector3, surface: (x: number, z: number) => number | null): void {
    const k = (to: number, cur: number, up: number, down: number) => (to > cur ? Math.min(to, cur + dt / up) : Math.max(to, cur - dt / down));
    this.rain = k(this.on ? 1 : 0, this.rain, 2.5, 2.5);
    this.sky = k(this.on ? 1 : 0, this.sky, 5, 12);
    this.wet = k(this.on ? 1 : 0, this.wet, 8, 40);
    this.puddle = k(this.on ? 1 : 0, this.puddle, 15, 70);
    U.uRain.value = this.rain;
    U.uWet.value = this.wet;
    U.uPuddle.value = this.puddle;
    this.group.visible = this.rain > 0.001;
    if (!this.group.visible) return;
    // the wind gusts a little
    const t = U.uTime.value;
    this.wind.set(1.3 + 0.7 * Math.sin(t * 0.31) * Math.sin(t * 0.07), 0, 0.5 + 0.3 * Math.sin(t * 0.23 + 1));
    // splashes: each lives ~0.4 s; respawn as many as the rain calls for, round where you are
    this.splashAcc += (this.nSplash / 0.42) * this.rain * dt;
    let n = Math.min(this.nSplash, Math.floor(this.splashAcc));
    this.splashAcc -= n;
    if (n > 0) {
      const C = this.sC.array as Float32Array;
      const B = this.sB.array as Float32Array;
      while (n-- > 0) {
        const r = 1.5 + Math.sqrt(Math.random()) * 15;
        const a = Math.random() * Math.PI * 2;
        const x = cam.x + Math.cos(a) * r;
        const z = cam.z + Math.sin(a) * r;
        const y = surface(x, z);
        const i = this.nextSplash;
        this.nextSplash = (this.nextSplash + 1) % this.nSplash;
        for (let v = 0; v < 4; v++) {
          C.set([x, y === null ? -1e4 : y + 0.02, z], (i * 4 + v) * 3);
          B[i * 4 + v] = t + Math.random() * 0.05;
        }
      }
      this.sC.needsUpdate = true;
      this.sB.needsUpdate = true;
    }
  }

  private async loadPuddles(): Promise<void> {
    const p = this.manifest.puddles;
    if (!p) return;
    try {
      const b = await fetchBundle<{ x0: number; z0: number; cell: number; w: number; h: number }>(p.url);
      const tex = new THREE.DataTexture(b.arrays.p as Uint8Array, b.meta.w, b.meta.h, THREE.RedFormat, THREE.UnsignedByteType);
      tex.minFilter = THREE.LinearFilter;
      tex.magFilter = THREE.LinearFilter;
      tex.needsUpdate = true;
      U.uPud.value = tex;
      U.uPudBox.value.set(b.meta.x0, b.meta.z0, b.meta.w * b.meta.cell, b.meta.h * b.meta.cell);
      U.uPudOn.value = 1;
    } catch (e) {
      console.warn('no puddle map', e);
    }
  }

  /** The drops: one thin quad each, positioned entirely in the vertex shader. */
  private makeStreaks(n: number): THREE.Mesh {
    const drop = new Float32Array(n * 4 * 4);
    const corner = new Float32Array(n * 4 * 2);
    const idx = new Uint32Array(n * 6);
    for (let i = 0; i < n; i++) {
      const d = [Math.random(), Math.random(), Math.random(), Math.random()];
      for (let v = 0; v < 4; v++) {
        drop.set(d, (i * 4 + v) * 4);
        corner.set([v & 1 ? 1 : -1, v >> 1], (i * 4 + v) * 2);
      }
      idx.set([i * 4, i * 4 + 1, i * 4 + 2, i * 4 + 1, i * 4 + 3, i * 4 + 2], i * 6);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 4 * 3), 3));
    g.setAttribute('aDrop', new THREE.BufferAttribute(drop, 4));
    g.setAttribute('aCorner', new THREE.BufferAttribute(corner, 2));
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    const m = new THREE.ShaderMaterial({
      uniforms: { uTime: U.uTime, uRain: U.uRain, uSkyAmb: U.uSkyAmb, uFogColor: U.uFogColor, uNight: U.uNight, uWind: this.windU },
      vertexShader: /* glsl */ `
        uniform float uTime;
        uniform float uRain;
        uniform vec3 uWind;
        attribute vec4 aDrop;
        attribute vec2 aCorner;
        varying float vA;
        varying float vTail;
        void main() {
          vec3 c = cameraPosition;
          float sp = ${SPEED.toFixed(1)} * (0.85 + 0.3 * aDrop.w);
          // fixed in the world (wrapping round the camera's box), falling and drifting with the wind
          float fall = mod(aDrop.z * ${H.toFixed(1)} + uTime * sp, ${H.toFixed(1)});
          float age = fall / sp;
          vec3 p;
          p.x = aDrop.x * ${BOX.toFixed(1)} + uWind.x * age;
          p.z = aDrop.y * ${BOX.toFixed(1)} + uWind.z * age;
          p.x = c.x + (fract((p.x - c.x) / ${BOX.toFixed(1)} + 0.5) - 0.5) * ${BOX.toFixed(1)};
          p.z = c.z + (fract((p.z - c.z) / ${BOX.toFixed(1)} + 0.5) - 0.5) * ${BOX.toFixed(1)};
          p.y = c.y + ${(H * 0.6).toFixed(1)} - fall;
          vec3 dir = normalize(vec3(uWind.x, -sp, uWind.z));
          float d = distance(c, p);
          vec3 side = normalize(cross(dir, normalize(c - p))) * (0.009 + d * 0.0016);
          float len = (0.32 + 0.3 * aDrop.w) * (1.0 + d * 0.012);
          vec3 wp = p - dir * len * aCorner.y + side * aCorner.x;
          // only as many as the rain calls for; none in your face, fading out far off
          float show = step(fract(aDrop.x * 7.31 + aDrop.y * 3.17 + aDrop.w * 1.9), uRain);
          vA = show * smoothstep(0.8, 3.0, d) * (1.0 - smoothstep(14.0, 21.0, d));
          vTail = aCorner.y;
          gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        precision highp float;
        uniform vec3 uSkyAmb;
        uniform vec3 uFogColor;
        uniform float uNight;
        varying float vA;
        varying float vTail;
        void main() {
          if (vA < 0.01) discard;
          vec3 col = mix(uFogColor, vec3(0.92, 0.95, 1.0), 0.45) * (1.0 - 0.5 * uNight) + uSkyAmb * 0.2;
          gl_FragColor = vec4(col, vA * 0.36 * (1.0 - 0.75 * vTail));
        }
      `,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide, // (each quad's winding depends on where you're looking from)
    });
    const mesh = new THREE.Mesh(g, m);
    mesh.frustumCulled = false;
    mesh.renderOrder = 5;
    return mesh;
  }

  /** Splash rings on the ground: a pool of flat quads, each re-placed by update() when it's done. */
  private makeSplashes(n: number): { mesh: THREE.Mesh; c: THREE.BufferAttribute; b: THREE.BufferAttribute } {
    const cAttr = new THREE.BufferAttribute(new Float32Array(n * 4 * 3).fill(-1e4), 3);
    const bAttr = new THREE.BufferAttribute(new Float32Array(n * 4).fill(-10), 1);
    const corner = new Float32Array(n * 4 * 2);
    const idx = new Uint32Array(n * 6);
    for (let i = 0; i < n; i++) {
      for (let v = 0; v < 4; v++) corner.set([v & 1 ? 1 : -1, v & 2 ? 1 : -1], (i * 4 + v) * 2);
      idx.set([i * 4, i * 4 + 2, i * 4 + 1, i * 4 + 1, i * 4 + 2, i * 4 + 3], i * 6);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 4 * 3), 3));
    g.setAttribute('aC', cAttr);
    g.setAttribute('aB', bAttr);
    g.setAttribute('aCorner', new THREE.BufferAttribute(corner, 2));
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    const m = new THREE.ShaderMaterial({
      uniforms: { uTime: U.uTime, uRain: U.uRain, uSkyAmb: U.uSkyAmb, uFogColor: U.uFogColor, uNight: U.uNight },
      vertexShader: /* glsl */ `
        uniform float uTime;
        attribute vec3 aC;
        attribute float aB;
        attribute vec2 aCorner;
        varying vec2 vUv;
        varying float vAge;
        void main() {
          float age = (uTime - aB) / 0.42;
          vAge = age;
          float R = 0.04 + 0.16 * clamp(age, 0.0, 1.0);
          vec4 wp = vec4(aC + vec3(aCorner.x, 0.0, aCorner.y) * R, 1.0);
          // toward the camera a touch, like the walk paving, so it shows on top of it
          vec3 toCam = cameraPosition - wp.xyz;
          float dc = length(toCam);
          wp.xyz += toCam / max(dc, 0.001) * min(0.09 + dc * 0.002, dc * 0.5);
          vUv = aCorner;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        precision highp float;
        uniform float uRain;
        uniform vec3 uSkyAmb;
        uniform vec3 uFogColor;
        uniform float uNight;
        varying vec2 vUv;
        varying float vAge;
        void main() {
          if (vAge < 0.0 || vAge > 1.0) discard;
          float r = length(vUv);
          float ring = smoothstep(0.55, 0.82, r) * (1.0 - smoothstep(0.86, 1.0, r));
          float crown = (1.0 - smoothstep(0.0, 0.35, r)) * (1.0 - smoothstep(0.0, 0.25, vAge));
          float a = max(ring, crown) * (1.0 - vAge) * 0.6 * uRain;
          if (a < 0.01) discard;
          vec3 col = mix(uFogColor, vec3(0.95, 0.97, 1.0), 0.5) * (1.0 - 0.5 * uNight) + uSkyAmb * 0.25;
          gl_FragColor = vec4(col, a);
        }
      `,
      transparent: true,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(g, m);
    mesh.frustumCulled = false;
    mesh.renderOrder = 4;
    return { mesh, c: cAttr, b: bAttr };
  }
}
