// Renders the 3D scene into an offscreen target and finishes it with a post pass. Three looks:
//   ps2  ~448 lines, upscaled, ordered dither, a little glow (the default)
//   ps3  720 lines, 2x MSAA, bloom, a filmic shoulder, warm/cool grade, vignette
//   hd   full resolution, 4x MSAA, no post effects ("regular")
import * as THREE from 'three';
import { makePostMaterial } from './materials';

export const PS2_LINES = 448;
export const PS3_LINES = 720;
export type RenderMode = 'ps2' | 'ps3' | 'hd';

function quadMat(frag: string, uniforms: Record<string, THREE.IUniform>): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
    `,
    fragmentShader: frag,
    depthTest: false,
    depthWrite: false,
  });
}

export class Ps2Pipeline {
  readonly renderer: THREE.WebGLRenderer;
  private rt: THREE.WebGLRenderTarget;
  private bloomA: THREE.WebGLRenderTarget | null = null;
  private bloomB: THREE.WebGLRenderTarget | null = null;
  private post: THREE.ShaderMaterial;
  private bright = quadMat(
    /* glsl */ `
      precision highp float;
      uniform sampler2D tSrc; uniform vec2 uTexel; varying vec2 vUv;
      void main() {
        vec3 c = vec3(0.0);
        c += texture2D(tSrc, vUv + uTexel * vec2(-1.0, -1.0)).rgb;
        c += texture2D(tSrc, vUv + uTexel * vec2(1.0, -1.0)).rgb;
        c += texture2D(tSrc, vUv + uTexel * vec2(-1.0, 1.0)).rgb;
        c += texture2D(tSrc, vUv + uTexel * vec2(1.0, 1.0)).rgb;
        c *= 0.25;
        float l = dot(c, vec3(0.3, 0.55, 0.15));
        gl_FragColor = vec4(c * smoothstep(0.62, 1.05, l), 1.0);
      }`,
    { tSrc: { value: null }, uTexel: { value: new THREE.Vector2() } },
  );
  private blur = quadMat(
    /* glsl */ `
      precision highp float;
      uniform sampler2D tSrc; uniform vec2 uDir; varying vec2 vUv;
      void main() {
        vec3 c = texture2D(tSrc, vUv).rgb * 0.227;
        c += (texture2D(tSrc, vUv + uDir * 1.38).rgb + texture2D(tSrc, vUv - uDir * 1.38).rgb) * 0.316;
        c += (texture2D(tSrc, vUv + uDir * 3.23).rgb + texture2D(tSrc, vUv - uDir * 3.23).rgb) * 0.07;
        gl_FragColor = vec4(c, 1.0);
      }`,
    { tSrc: { value: null }, uDir: { value: new THREE.Vector2() } },
  );
  private quad: THREE.Mesh;
  private postScene = new THREE.Scene();
  private postCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  mode: RenderMode = 'ps2';
  private w = 1;
  private h = 1;

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: false,
      powerPreference: 'high-performance',
      stencil: false,
    });
    this.renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    this.renderer.setClearColor(0x000000, 1);
    this.renderer.info.autoReset = false;
    this.rt = new THREE.WebGLRenderTarget(2, 2, { depthBuffer: true, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
    this.post = makePostMaterial();
    const tri = new THREE.BufferGeometry();
    tri.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
    tri.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 2, 0, 0, 2], 2));
    this.quad = new THREE.Mesh(tri, this.post);
    this.quad.frustumCulled = false;
    this.postScene.add(this.quad);
  }

  /** kept for old callers: crisp = the regular look */
  set crisp(on: boolean) {
    this.mode = on ? 'hd' : 'ps2';
  }

  setMode(mode: RenderMode): void {
    if (mode !== 'hd') mode = 'ps2'; // (the PS3 look is retired)
    this.mode = mode;
    this.resize(this.w, this.h, true);
  }

  resize(cssW: number, cssH: number, force = false): void {
    if (!force && cssW === this.w && cssH === this.h) return;
    this.w = cssW;
    this.h = cssH;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(cssW, cssH, false);
    const full = [Math.round(cssW * dpr), Math.round(cssH * dpr)];
    let rh = full[1]!;
    if (this.mode === 'ps2') rh = Math.min(PS2_LINES, rh);
    else if (this.mode === 'ps3') rh = Math.min(PS3_LINES, rh);
    const rw = this.mode === 'hd' ? full[0]! : Math.round((rh * cssW) / cssH);
    this.rt.dispose();
    this.rt = new THREE.WebGLRenderTarget(rw, rh, {
      depthBuffer: true,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      samples: this.mode === 'hd' ? 4 : this.mode === 'ps3' ? 2 : 0,
      colorSpace: THREE.NoColorSpace,
    });
    this.bloomA?.dispose();
    this.bloomB?.dispose();
    this.bloomA = this.bloomB = null;
    if (this.mode === 'ps3') {
      const bw = Math.max(2, Math.round(rw / 4));
      const bh = Math.max(2, Math.round(rh / 4));
      const opt = { depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, type: THREE.HalfFloatType };
      this.bloomA = new THREE.WebGLRenderTarget(bw, bh, opt);
      this.bloomB = new THREE.WebGLRenderTarget(bw, bh, opt);
    }
    const u = this.post.uniforms;
    u.uRes!.value.set(rw, rh);
    u.uDither!.value = this.mode === 'ps2' ? 1 : 0;
    u.uGlow!.value = this.mode === 'ps2' ? 1 : 0;
    u.uMode!.value = this.mode === 'ps2' ? 0 : this.mode === 'ps3' ? 1 : 2;
  }

  get internalSize(): [number, number] {
    return [this.rt.width, this.rt.height];
  }

  private pass(mat: THREE.ShaderMaterial, target: THREE.WebGLRenderTarget | null): void {
    this.quad.material = mat;
    this.renderer.setRenderTarget(target);
    this.renderer.render(this.postScene, this.postCam);
  }

  render(scene: THREE.Scene, camera: THREE.Camera): void {
    this.renderer.setRenderTarget(this.rt);
    this.renderer.render(scene, camera);
    if (this.mode === 'ps3' && this.bloomA && this.bloomB) {
      this.bright.uniforms.tSrc!.value = this.rt.texture;
      this.bright.uniforms.uTexel!.value.set(1 / this.rt.width, 1 / this.rt.height);
      this.pass(this.bright, this.bloomA);
      this.blur.uniforms.tSrc!.value = this.bloomA.texture;
      this.blur.uniforms.uDir!.value.set(1 / this.bloomA.width, 0);
      this.pass(this.blur, this.bloomB);
      this.blur.uniforms.tSrc!.value = this.bloomB.texture;
      this.blur.uniforms.uDir!.value.set(0, 1 / this.bloomA.height);
      this.pass(this.blur, this.bloomA);
      this.post.uniforms.tBloom!.value = this.bloomA.texture;
    }
    this.post.uniforms.tScene!.value = this.rt.texture;
    this.pass(this.post, null);
  }
}
