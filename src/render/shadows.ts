// Sun shadows: every frame (or every other frame on the PS2 look) the shadow casters are drawn into
// a depth map from an orthographic camera looking down the sun direction, centred on the player and
// snapped to whole texels so edges don't crawl as you walk. Materials read it through the shared
// uniforms (uShadowMap / uShadowMat) in materials.ts.
import * as THREE from 'three';
import { getLeafTex, U } from './materials';

/** Layer that shadow casters are tagged with (in addition to layer 0). */
export const CASTER_LAYER = 1;

/** Tag an object (and everything under it) as a shadow caster. */
export function castShadows(o: THREE.Object3D): void {
  o.traverse((c) => c.layers.enable(CASTER_LAYER));
}

function depthMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { uLeaf: { value: getLeafTex() } },
    vertexShader: /* glsl */ `
      #include <common>
      #include <skinning_pars_vertex>
      attribute float aLeaf;
      varying vec2 vUv;
      varying float vLeaf;
      void main() {
        #include <skinbase_vertex>
        #include <begin_vertex>
        #include <skinning_vertex>
        vec4 p = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          p = instanceMatrix * p;
        #endif
        vUv = uv;
        vLeaf = aLeaf;
        gl_Position = projectionMatrix * viewMatrix * modelMatrix * p;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uLeaf;
      varying vec2 vUv;
      varying float vLeaf;
      void main() {
        if (vLeaf > 0.5 && texture2D(uLeaf, vUv).a < 0.5) discard;
        gl_FragColor = vec4(1.0);
      }
    `,
    side: THREE.DoubleSide,
  });
}

export class SunShadows {
  private rt: THREE.WebGLRenderTarget;
  readonly cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 1200);
  private mat = depthMaterial();
  private size = 0;
  private radius = 70;
  enabled = true;
  /** render every n-th frame (the PS2 look can afford stale shadows) */
  every = 1;
  private frame = 0;
  private tmp = new THREE.Vector3();
  private bias = new THREE.Matrix4().set(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1);

  constructor() {
    this.rt = this.makeTarget(2048);
    this.cam.layers.set(CASTER_LAYER);
  }

  private makeTarget(size: number): THREE.WebGLRenderTarget {
    this.size = size;
    const rt = new THREE.WebGLRenderTarget(size, size, { depthBuffer: true });
    rt.depthTexture = new THREE.DepthTexture(size, size, THREE.UnsignedIntType);
    rt.depthTexture.minFilter = THREE.NearestFilter;
    rt.depthTexture.magFilter = THREE.NearestFilter;
    return rt;
  }

  configure(size: number, radius: number, every: number): void {
    if (size !== this.size) {
      this.rt.dispose();
      this.rt = this.makeTarget(size);
    }
    this.radius = radius;
    this.every = every;
  }

  /** Draw the casters around (cx, cz). Call before the main render. */
  update(renderer: THREE.WebGLRenderer, scene: THREE.Scene, cx: number, cy: number, cz: number, sunUp: boolean): void {
    const on = this.enabled && sunUp;
    U.uShadowOn.value = on ? 1 : 0;
    if (!on) return;
    if (this.frame++ % this.every !== 0) return;
    const R = this.radius;
    const d = U.uSunDir.value;
    // light-space basis; snap the centre to whole texels so shadow edges hold still
    const fwd = this.tmp.copy(d).negate();
    const up = Math.abs(fwd.y) > 0.99 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(0, 1, 0);
    const right = new THREE.Vector3().crossVectors(fwd, up).normalize();
    const camUp = new THREE.Vector3().crossVectors(right, fwd).normalize();
    const texel = (2 * R) / this.size;
    const c = new THREE.Vector3(cx, cy, cz);
    const a = Math.round(c.dot(right) / texel) * texel;
    const b = Math.round(c.dot(camUp) / texel) * texel;
    const along = c.dot(fwd);
    const snapped = new THREE.Vector3().addScaledVector(right, a).addScaledVector(camUp, b).addScaledVector(fwd, along);
    const back = 600;
    this.cam.position.copy(snapped).addScaledVector(d, back);
    this.cam.up.copy(camUp);
    this.cam.lookAt(snapped);
    this.cam.left = -R;
    this.cam.right = R;
    this.cam.top = R;
    this.cam.bottom = -R;
    this.cam.near = 1;
    this.cam.far = back + 220;
    this.cam.updateProjectionMatrix();
    this.cam.updateMatrixWorld();

    const prevOverride = scene.overrideMaterial;
    const prevTarget = renderer.getRenderTarget();
    const prevBg = scene.background;
    scene.overrideMaterial = this.mat;
    scene.background = null;
    renderer.setRenderTarget(this.rt);
    renderer.clear(true, true, false);
    renderer.render(scene, this.cam);
    renderer.setRenderTarget(prevTarget);
    scene.overrideMaterial = prevOverride;
    scene.background = prevBg;

    U.uShadowMap.value = this.rt.depthTexture;
    U.uShadowMat.value.multiplyMatrices(this.cam.projectionMatrix, this.cam.matrixWorldInverse).premultiply(this.bias);
    U.uShadowTexel.value = 1 / this.size;
    // depth range is ~820 m: ~0.15 m of bias
    U.uShadowBias.value = 0.15 / (this.cam.far - this.cam.near);
  }
}
