// Distant skyline: the tall buildings around campus that aren't modelled (Center City, Drexel,
// University City towers), as plain prisms. Drawn right after the sky as a backdrop: each vertex
// is pulled in along its line of sight to a fixed radius (so it keeps its size and place on the
// horizon but never pokes through the far plane), with no depth writes, far buildings first.
import * as THREE from 'three';
import type { Manifest } from '../../shared/format';
import { U } from '../render/materials';
import { fetchBundle } from './loader';

export async function loadSkyline(m: Manifest): Promise<THREE.Mesh | null> {
  if (!m.skyline) return null;
  const b = await fetchBundle<{ scale: number; count: number }>(m.skyline.url);
  const p16 = b.arrays.p as Int16Array;
  const n8 = b.arrays.n as Uint8Array;
  const pos = new Float32Array(p16.length);
  for (let i = 0; i < p16.length; i++) pos[i] = p16[i]! * b.meta.scale;
  const nrm = new Float32Array(n8.length);
  for (let i = 0; i < n8.length; i++) nrm[i] = (n8[i]! - 128) / 127;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  const mat = new THREE.ShaderMaterial({
    uniforms: { ...U, uR: { value: 600 } },
    vertexShader: /* glsl */ `
      uniform float uR;
      uniform vec3 uSunDir; uniform vec3 uSunColor; uniform vec3 uSkyAmb; uniform vec3 uGroundAmb;
      varying vec3 vLight; varying vec3 vReal; varying float vDist;
      void main() {
        vec3 wp = position;
        vec3 d = wp - cameraPosition;
        float dist = length(d.xz);
        vDist = dist;
        vReal = wp;
        float k = dist > uR ? uR / dist : 1.0;
        vec3 p = cameraPosition + d * k;
        vec3 n = normalize(normal);
        vLight = mix(uGroundAmb, uSkyAmb, n.y * 0.5 + 0.5) + uSunColor * max(dot(n, uSunDir), 0.0) * 0.9;
        gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform vec3 uFogColor; uniform vec3 uHorizon; uniform vec3 uSunColor; uniform vec3 uSunDir; uniform float uNight;
      varying vec3 vLight; varying vec3 vReal; varying float vDist;
      float h21(vec2 p) { return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5453); }
      void main() {
        // glass and stone towers: a cool gray-blue, faint floor lines, lit windows at night
        vec3 col = vec3(0.5, 0.54, 0.6);
        float floorLine = step(0.82, fract(vReal.y / 3.8));
        col *= 1.0 - 0.12 * floorLine;
        vec3 c = col * vLight;
        float win = step(0.62, h21(floor(vec2(vReal.x + vReal.z, vReal.y) / vec2(2.2, 3.8))));
        c += vec3(1.0, 0.82, 0.55) * win * uNight * 0.55 * (1.0 - floorLine);
        // aerial perspective: kilometres of haze, warmer toward the sun
        vec3 v = normalize(vReal - cameraPosition);
        float toward = pow(max(dot(normalize(v.xz), normalize(uSunDir.xz)), 0.0), 4.0);
        vec3 haze = mix(uFogColor, uHorizon, 0.5) + uSunColor * toward * 0.12 * (1.0 - uNight);
        float a = 0.42 + 0.3 * smoothstep(1200.0, 6000.0, vDist);
        gl_FragColor = vec4(mix(c, haze, a), 1.0);
      }
    `,
    depthWrite: false,
    depthTest: false,
  });
  const mesh = new THREE.Mesh(g, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = -9;
  mesh.name = 'skyline';
  return mesh;
}
