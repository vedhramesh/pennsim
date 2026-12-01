// Loads a user-supplied .glb and converts its materials to the game's unlit-friendly shaders
// (the scene has no three.js lights; everything is custom Gouraud + fog).
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { makeLitMaterial, U } from '../render/materials';
import { assetUrl } from '../world/loader';

const loader = new GLTFLoader();

function texturedMaterial(map: THREE.Texture): THREE.ShaderMaterial {
  map.colorSpace = THREE.NoColorSpace;
  return new THREE.ShaderMaterial({
    uniforms: { ...U, uTex: { value: map } },
    vertexShader: /* glsl */ `
      uniform vec3 uSunDir; uniform vec3 uSunColor; uniform vec3 uSkyAmb; uniform vec3 uGroundAmb;
      varying vec2 vUv; varying vec3 vLight; varying vec3 vWorld;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorld = wp.xyz; vUv = uv;
        vec3 n = normalize(mat3(modelMatrix) * normal);
        vLight = mix(uGroundAmb, uSkyAmb, n.y * 0.5 + 0.5) + uSunColor * max(dot(n, uSunDir), 0.0);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform sampler2D uTex; uniform vec3 uFogColor; uniform float uFogNear; uniform float uFogFar;
      varying vec2 vUv; varying vec3 vLight; varying vec3 vWorld;
      void main() {
        vec4 t = texture2D(uTex, vUv);
        if (t.a < 0.5) discard;
        vec3 c = t.rgb * vLight;
        c = mix(c, uFogColor, smoothstep(uFogNear, uFogFar, distance(vWorld, cameraPosition)));
        gl_FragColor = vec4(c, 1.0);
      }`,
    side: THREE.DoubleSide,
  });
}

export async function loadGlb(path: string): Promise<THREE.Object3D> {
  const gltf = await loader.loadAsync(assetUrl(path));
  const root = gltf.scene;
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    const src = (Array.isArray(m.material) ? m.material[0] : m.material) as THREE.MeshStandardMaterial;
    if (src?.map) {
      m.material = texturedMaterial(src.map);
    } else {
      const g = m.geometry;
      const n = g.getAttribute('position').count;
      const c = src?.color ?? new THREE.Color(0.7, 0.7, 0.7);
      if (!g.getAttribute('color')) {
        const arr = new Float32Array(n * 3);
        for (let i = 0; i < n; i++) arr.set([c.r, c.g, c.b], i * 3);
        g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
      }
      if (!g.getAttribute('aEmissive')) g.setAttribute('aEmissive', new THREE.BufferAttribute(new Float32Array(n), 1));
      if (!g.getAttribute('normal')) g.computeVertexNormals();
      m.material = makeLitMaterial({ side: THREE.DoubleSide });
    }
  });
  return root;
}
