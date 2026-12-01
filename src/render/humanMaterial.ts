// The player's material: skinned, lit per pixel, with the fabric / skin / face detail painted
// procedurally from aMat = (material id, u around the part from the front, v along it, part id).
import * as THREE from 'three';
import { COMMON, SHADOW, U } from './materials';

export function makeHumanMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { ...U, uFade: { value: 1 } },
    vertexShader: /* glsl */ `
      #include <common>
      #include <skinning_pars_vertex>
      attribute vec3 color;
      attribute vec4 aMat;
      varying vec3 vColor;
      varying vec4 vMat;
      varying vec3 vN;
      varying vec3 vWorld;
      varying vec3 vObj;
      void main() {
        #include <skinbase_vertex>
        #include <beginnormal_vertex>
        #include <skinnormal_vertex>
        #include <begin_vertex>
        #include <skinning_vertex>
        vec4 wp = modelMatrix * vec4(transformed, 1.0);
        vWorld = wp.xyz;
        vObj = position;
        vN = normalize(mat3(modelMatrix) * objectNormal);
        vColor = color;
        vMat = aMat;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      ${COMMON}
      ${SHADOW}
      varying vec3 vColor;
      varying vec4 vMat;
      varying vec3 vN;
      varying vec3 vWorld;
      varying vec3 vObj;
      float n2(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(mix(hash12(i), hash12(i + vec2(1.0, 0.0)), f.x), mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0, 1.0)), f.x), f.y);
      }
      // anti-aliased line: 1 on the line of half-width w (in the units of x)
      float aline(float x, float w) {
        float fw = max(fwidth(x), 1e-4);
        return 1.0 - smoothstep(w - fw, w + fw, abs(x));
      }
      float disc(vec2 p, float r) {
        float fw = max(length(fwidth(p)), 1e-4);
        return 1.0 - smoothstep(r - fw, r + fw, length(p));
      }
      uniform float uFade;
      void main() {
        int m = int(vMat.x + 0.5);
        int part = int(vMat.w + 0.5);
        float u = vMat.y;                 // 0 front, 0.25 the model's left, 0.5 back
        float v = vMat.z;
        float ang = (u > 0.5 ? u - 1.0 : u) * 6.2831853;   // -π..π, 0 = front
        vec3 col = vColor;
        vec3 n = normalize(vN);
        if (!gl_FrontFacing) n = -n;
        float spec = 0.0;
        float specPow = 24.0;
        float far = smoothstep(0.004, 0.012, length(fwidth(vObj)));
        vec2 q = vObj.xz;

        if (m == 0) {
          // skin; the face lives on the head part (v = height from the head centre)
          col *= 0.94 + 0.08 * n2(vObj.xy * 60.0);
          if (part == 5) {
            // face, painted on the head (v = latitude): eyes, brows, lips, shade under the nose
            float lat = v;
            float fx = sin(ang) * 0.076;           // metres across the face
            float fy = lat * 0.117;                // metres up the face
            float front = smoothstep(0.1, 0.6, cos(ang));
            for (int k = 0; k < 2; k++) {
              float ex = k == 0 ? 0.032 : -0.032;
              vec2 e = vec2(fx - ex, fy + 0.0035);
              float white = disc(e * vec2(1.0, 2.4), 0.0115);
              float iris = disc(e - vec2(-0.0015 * sign(ex), 0.0), 0.0052);
              float pupil = disc(e - vec2(-0.0015 * sign(ex), 0.0), 0.0022);
              col = mix(col, vec3(0.84, 0.82, 0.78), white * front * 0.85);
              col = mix(col, vec3(0.2, 0.13, 0.08), iris * white * front);
              col = mix(col, vec3(0.03, 0.02, 0.02), pupil * white * front);
              // upper lid line and the crease above it
              float lid = aline(e.y - 0.0042 + e.x * e.x * 22.0, 0.0011) * step(abs(e.x), 0.0125);
              col = mix(col, col * 0.45, lid * front);
              col = mix(col, col * 0.85, aline(e.y - 0.0085 + e.x * e.x * 18.0, 0.0012) * step(abs(e.x), 0.013) * front);
              // brows
              vec2 bw = vec2(fx - ex * 1.05, fy - 0.0125 + (fx - ex) * (fx - ex) * 12.0);
              float brow = step(abs(bw.x), 0.019) * aline(bw.y, 0.0024 - abs(bw.x) * 0.05);
              col = mix(col, vec3(0.07, 0.055, 0.045), brow * front * 0.95);
            }
            // lips
            vec2 lp = vec2(fx, fy + 0.0868);
            float lipW = 0.025 - lp.y * lp.y * 60.0;
            float lips = step(abs(lp.x), lipW) * (aline(lp.y - 0.003, 0.0032) + aline(lp.y + 0.0032, 0.0035));
            col = mix(col, col * vec3(0.8, 0.56, 0.54), clamp(lips, 0.0, 1.0) * front);
            col = mix(col, col * 0.55, aline(lp.y, 0.0009) * step(abs(lp.x), 0.024) * front);
            // nostrils and the shadow under the nose
            col *= 1.0 - 0.22 * front * smoothstep(0.016, 0.0, abs(fx)) * smoothstep(-0.07, -0.062, fy) * smoothstep(-0.052, -0.06, fy);
            // a little colour in the cheeks
            col = mix(col, col * vec3(1.04, 0.95, 0.93), front * smoothstep(0.02, 0.0, abs(abs(fx) - 0.042) - 0.004) * smoothstep(0.03, 0.0, abs(fy + 0.025)));
          }
          spec = 0.12;
        } else if (m == 1) {
          // hair: strands running back from the hairline, a sheen band
          float st = n2(vec2(ang * 18.0, v * 3.0)) * 0.6 + n2(vec2(ang * 45.0, v * 9.0)) * 0.4;
          col *= 0.75 + 0.5 * st;
          spec = 0.35;
          specPow = 40.0;
        } else if (m == 2 || m == 12) {
          // knit / fleece: soft, a little fuzz
          col *= 0.92 + 0.1 * n2(vObj.xy * 140.0) * (1.0 - far);
          if (part == 0 && m == 2) {
            // quarter-zip: zip down the front of the collar and chest
            float zx = abs(ang) * 0.17;
            float zip = step(1.36, vObj.y) * aline(zx, 0.004);
            col = mix(col, vec3(0.62, 0.62, 0.6), zip);
          }
          if (part == 0 && m == 12 && vObj.y > 0.88 && vObj.y < 1.06 && cos(ang) > 0.0) {
            // hoodie pocket
            float px = abs(sin(ang)) * 0.17;
            float edge = aline(px - 0.11 + (vObj.y - 0.88) * 0.25, 0.003) + aline(vObj.y - 1.06, 0.003);
            col = mix(col, col * 0.7, clamp(edge, 0.0, 1.0) * (1.0 - far));
          }
        } else if (m == 3) {
          // rib knit: fine vertical ridges
          col *= 0.88 + 0.16 * step(0.5, fract(ang * 40.0)) * (1.0 - far);
        } else if (m == 4) {
          // denim: diagonal twill, worn lighter on the front of the thighs, outer seam
          float tw = fract((vObj.y + ang * 0.06) * 220.0);
          col *= 0.9 + 0.14 * step(0.5, tw) * (1.0 - far) + 0.1 * n2(vObj.xy * 30.0);
          if (part == 3 || part == 4) {
            float fade = smoothstep(0.35, 0.0, abs(ang)) * smoothstep(0.55, 0.85, v);
            col = mix(col, col * 1.35 + 0.04, fade * 0.45);
            float outer = part == 3 ? ang - 1.57 : ang + 1.57;
            col = mix(col, vec3(0.62, 0.45, 0.22), aline(outer * 0.07, 0.0012) * (1.0 - far));
          }
          if (part == 0 && vObj.y < 1.0 && cos(ang) < -0.3) {
            // back pockets
            float px = abs(sin(ang));
            float pocket = step(0.25, px) * step(px, 0.75) * step(0.86, vObj.y) * step(vObj.y, 0.97);
            col = mix(col, col * 0.85, pocket);
            col = mix(col, vec3(0.62, 0.45, 0.22), (aline(px - 0.25, 0.01) + aline(px - 0.75, 0.01)) * step(0.86, vObj.y) * step(vObj.y, 0.97) * (1.0 - far));
          }
        } else if (m == 5) {
          // chino twill, a pressed crease down the front of each leg
          col *= 0.94 + 0.07 * step(0.5, fract((vObj.y - ang * 0.05) * 260.0)) * (1.0 - far) + 0.04 * n2(vObj.xy * 25.0);
          if (part == 3 || part == 4) col *= 1.0 + 0.1 * aline(ang * 0.06, 0.002) * (1.0 - far);
        } else if (m == 6) {
          // wool overcoat: dense fibres, double-breasted front, lapels opening onto the shirt
          col *= 0.9 + 0.12 * n2(vObj.xy * 90.0) * (1.0 - far);
          float y = vObj.y;
          float fx = sin(ang) * 0.2;              // ~ metres across the front
          bool front = cos(ang) > 0.0;
          if (part == 0 && front) {
            // V opening from the collar down to ~1.22 m, cream shirt inside
            float vw = 0.05 * smoothstep(1.29, 1.47, y);
            float inV = step(abs(fx + 0.008), vw) * step(1.29, y);
            col = mix(col, vec3(0.9, 0.86, 0.76) * (0.95 + 0.05 * n2(vObj.xy * 80.0)), inV);
            // lapel edges (a soft shadow line just outside the V) and the notch
            float edge = aline(abs(fx + 0.008) - vw - 0.004, 0.003) * step(1.29, y);
            float lapelOut = aline(abs(fx + 0.008) - vw - 0.06 * smoothstep(1.27, 1.42, y), 0.0025) * step(1.27, y) * step(y, 1.45);
            col = mix(col, col * 0.45, clamp(edge + lapelOut * 0.7, 0.0, 1.0) * (1.0 - far));
            // overlap edge running down to the hem
            col = mix(col, col * 0.4, aline(fx - 0.07, 0.0025) * step(y, 1.29) * (1.0 - far));
            // six buttons, two columns
            for (int r = 0; r < 3; r++) {
              float by = 1.17 - float(r) * 0.125;
              for (int c = 0; c < 2; c++) {
                float bx = c == 0 ? -0.055 : 0.055;
                float b = disc(vec2(fx - bx, y - by), 0.011);
                col = mix(col, vec3(0.03, 0.03, 0.035), b);
                spec = max(spec, b * 0.4);
              }
            }
            // pocket flaps
            float pf = step(0.07, abs(fx)) * step(abs(fx), 0.17) * aline(y - 0.9 - (abs(fx) - 0.07) * 0.15, 0.003);
            col = mix(col, col * 0.5, pf * (1.0 - far));
          }
          if (part == 13) {
            // coat skirt: overlap edge in front, a vent at the back
            col = mix(col, col * 0.4, aline(fx - 0.075, 0.0025) * step(0.0, cos(ang)) * (1.0 - far));
            col = mix(col, col * 0.5, aline(sin(ang) * 0.2, 0.002) * step(cos(ang), -0.7) * step(y, 0.72) * (1.0 - far));
          }
          spec = 0.04;
        } else if (m == 7) {
          // puffer: baffle seams every 10 cm and a nylon sheen
          float seam = aline(fract((vObj.y + 0.02) / 0.1) - 0.5, 0.06);
          col *= 1.0 - 0.35 * (1.0 - seam) * 0.0 - 0.3 * aline(fract((vObj.y + 0.02) / 0.1), 0.05) * (1.0 - far);
          spec = 0.55;
          specPow = 16.0;
          if (part == 0) col = mix(col, vec3(0.1, 0.1, 0.1), aline(sin(ang) * 0.2, 0.003) * step(0.0, cos(ang)) * (1.0 - far));
        } else if (m == 8) {
          // leather: polished highlights, the welt where the upper meets the sole
          col *= 0.9 + 0.1 * n2(vObj.xy * 50.0);
          spec = 0.6;
          specPow = 30.0;
        } else if (m == 9) {
          // sneaker upper: laces down the top, a side panel
          col *= 0.95 + 0.05 * n2(vObj.xy * 70.0);
          float lace = aline(sin(ang) * 0.05, 0.006) * step(0.75, cos(ang)) * step(0.5, fract(vObj.z * 55.0));
          col = mix(col, col * 0.8, lace * (1.0 - far));
          spec = 0.15;
        } else if (m == 10) {
          // backpack nylon: weave, zips
          col *= 0.9 + 0.12 * n2(vObj.xy * 160.0) * (1.0 - far);
          if (part == 8) col = mix(col, vec3(0.2, 0.2, 0.21), aline(vObj.y - 1.36, 0.003) * (1.0 - far));
          spec = 0.25;
        } else if (m == 11) {
          col *= 0.96 + 0.05 * n2(vObj.xy * 120.0);
        } else if (m == 13) {
          // sole: a darker edge line
          col *= 0.92;
        }

        // lighting: hemisphere ambient, sun with shadows, a little sheen and a rim so you read
        // against the background at PS2 resolution
        vec3 amb = mix(uGroundAmb, uSkyAmb, n.y * 0.5 + 0.5);
        float ndl = max(dot(n, uSunDir), 0.0);
        // skin scatters light past the terminator: a soft wrap and a warm tint in the falloff
        if (m == 0) {
          float wrap = max((dot(n, uSunDir) + 0.35) / 1.35, 0.0);
          col *= mix(vec3(1.0), vec3(1.06, 0.95, 0.92), smoothstep(0.5, 0.0, wrap) * smoothstep(0.0, 0.2, wrap));
          ndl = wrap * wrap * 0.85 + ndl * 0.15;
        }
        float sh = ndl > 0.0 ? shadowRaw(vWorld, n, ndl) : 1.0;
        if (uShadowOn < 0.5) sh = 1.0;
        vec3 vdir = normalize(cameraPosition - vWorld);
        vec3 hv = normalize(uSunDir + vdir);
        float sp = pow(max(dot(n, hv), 0.0), specPow) * spec * sh;
        float rim = pow(1.0 - max(dot(n, vdir), 0.0), 3.0) * 0.18;
        vec3 c = col * (amb + uSunColor * ndl * sh) + uSunColor * sp + (uSkyAmb + uSunColor * 0.3) * rim * col;
        c = mix(c, fogTint(vWorld), fogAt(vWorld));
        // fading in (someone who's just come into view far off): an ordered dither, no sorting
        if (uFade < 0.999) {
          vec2 q = mod(floor(gl_FragCoord.xy), 4.0);
          float th = (mod(q.x + q.y * 2.0, 4.0) * 4.0 + mod(q.x * 2.0 + q.y * 3.0, 4.0) + 0.5) / 16.0;
          if (th > uFade) discard;
        }
        gl_FragColor = vec4(c, 1.0);
      }
    `,
  });
}
