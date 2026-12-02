// Sun position + palette. Modes: frozen golden hour (default), live Philadelphia time, manual slider.
import * as THREE from 'three';
import { U } from '../render/materials';

export type TimeMode = 'golden' | 'live' | 'manual';

const PHILLY = { lat: 39.9514616, lon: -75.1937296 };
const DEG = Math.PI / 180;

/** NOAA solar position. Returns elevation/azimuth in degrees (azimuth clockwise from north). */
export function solarPosition(date: Date, lat = PHILLY.lat, lon = PHILLY.lon) {
  const jd = date.getTime() / 86400000 + 2440587.5;
  const T = (jd - 2451545) / 36525;
  const L0 = (280.46646 + T * (36000.76983 + T * 0.0003032)) % 360;
  const M = 357.52911 + T * (35999.05029 - 0.0001537 * T);
  const e = 0.016708634 - T * (0.000042037 + 0.0000001267 * T);
  const C =
    Math.sin(M * DEG) * (1.914602 - T * (0.004817 + 0.000014 * T)) +
    Math.sin(2 * M * DEG) * (0.019993 - 0.000101 * T) +
    Math.sin(3 * M * DEG) * 0.000289;
  const omega = 125.04 - 1934.136 * T;
  const lambda = L0 + C - 0.00569 - 0.00478 * Math.sin(omega * DEG);
  const eps0 = 23 + (26 + (21.448 - T * (46.815 + T * (0.00059 - T * 0.001813))) / 60) / 60;
  const eps = eps0 + 0.00256 * Math.cos(omega * DEG);
  const decl = Math.asin(Math.sin(eps * DEG) * Math.sin(lambda * DEG));
  const y = Math.tan((eps / 2) * DEG) ** 2;
  const eot =
    4 *
    (y * Math.sin(2 * L0 * DEG) -
      2 * e * Math.sin(M * DEG) +
      4 * e * y * Math.sin(M * DEG) * Math.cos(2 * L0 * DEG) -
      0.5 * y * y * Math.sin(4 * L0 * DEG) -
      1.25 * e * e * Math.sin(2 * M * DEG)) /
    DEG;
  const utcMin = date.getUTCHours() * 60 + date.getUTCMinutes() + date.getUTCSeconds() / 60;
  const tst = (((utcMin + eot + 4 * lon) % 1440) + 1440) % 1440;
  const ha = (tst / 4 - 180) * DEG;
  const la = lat * DEG;
  const cosZ = Math.sin(la) * Math.sin(decl) + Math.cos(la) * Math.cos(decl) * Math.cos(ha);
  const zen = Math.acos(Math.max(-1, Math.min(1, cosZ)));
  const elev = 90 - zen / DEG;
  const az = (Math.atan2(Math.sin(ha), Math.cos(ha) * Math.sin(la) - Math.tan(decl) * Math.cos(la)) / DEG + 180 + 360) % 360;
  return { elev, az };
}

const NY_FMT = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  hourCycle: 'h23',
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
  hour: 'numeric',
  minute: 'numeric',
  second: 'numeric',
});

function nyParts(d: Date) {
  const o: Record<string, number> = {};
  for (const p of NY_FMT.formatToParts(d)) if (p.type !== 'literal') o[p.type] = Number(p.value);
  return o as { year: number; month: number; day: number; hour: number; minute: number; second: number };
}

/** Philadelphia local hour (0-24) right now. */
export function phillyHourNow(now = new Date()): number {
  const p = nyParts(now);
  return p.hour + p.minute / 60 + p.second / 3600;
}

/** The UTC instant for a Philadelphia local hour today. */
export function dateForPhillyHour(hour: number, now = new Date()): Date {
  const p = nyParts(now);
  let t = Date.UTC(p.year, p.month - 1, p.day) + hour * 3600e3;
  for (let i = 0; i < 2; i++) {
    const q = nyParts(new Date(t));
    const asIfUtc = Date.UTC(q.year, q.month - 1, q.day, q.hour, q.minute, q.second);
    const wanted = Date.UTC(p.year, p.month - 1, p.day) + hour * 3600e3;
    t += wanted - asIfUtc;
  }
  return new Date(t);
}

interface Key {
  e: number;
  sun: number[];
  sky: number[];
  gnd: number[];
  fog: number[];
  zen: number[];
  hor: number[];
  night: number;
  near: number;
  far: number;
}
const KEYS: Key[] = [
  { e: -18, sun: [0.13, 0.15, 0.24], sky: [0.13, 0.16, 0.27], gnd: [0.06, 0.06, 0.09], fog: [0.06, 0.08, 0.14], zen: [0.02, 0.03, 0.08], hor: [0.08, 0.1, 0.18], night: 1, near: 60, far: 480 },
  { e: -7, sun: [0.12, 0.13, 0.22], sky: [0.24, 0.25, 0.4], gnd: [0.1, 0.09, 0.13], fog: [0.27, 0.25, 0.38], zen: [0.08, 0.12, 0.28], hor: [0.5, 0.34, 0.38], night: 0.85, near: 80, far: 560 },
  { e: -1, sun: [0.9, 0.38, 0.2], sky: [0.42, 0.38, 0.5], gnd: [0.2, 0.15, 0.14], fog: [0.85, 0.5, 0.4], zen: [0.22, 0.28, 0.52], hor: [1.0, 0.5, 0.3], night: 0.45, near: 110, far: 650 },
  // golden hour: a warm low sun; the shade under it lit by a cool lavender sky, not muddy brown
  { e: 7, sun: [1.5, 1.0, 0.6], sky: [0.76, 0.72, 0.86], gnd: [0.46, 0.38, 0.34], fog: [0.96, 0.74, 0.58], zen: [0.32, 0.47, 0.74], hor: [1.0, 0.76, 0.54], night: 0, near: 140, far: 760 },
  { e: 22, sun: [1.22, 1.12, 0.98], sky: [0.68, 0.74, 0.86], gnd: [0.4, 0.37, 0.32], fog: [0.74, 0.8, 0.87], zen: [0.3, 0.52, 0.85], hor: [0.76, 0.84, 0.92], night: 0, near: 170, far: 880 },
  { e: 70, sun: [1.25, 1.2, 1.12], sky: [0.7, 0.77, 0.9], gnd: [0.42, 0.39, 0.34], fog: [0.7, 0.8, 0.9], zen: [0.26, 0.48, 0.85], hor: [0.72, 0.82, 0.92], night: 0, near: 180, far: 900 },
];

function lerpArr(a: number[], b: number[], t: number) {
  return a.map((v, i) => v + (b[i]! - v) * t);
}

export class TimeOfDay {
  mode: TimeMode = 'golden';
  manualHour = 18.5;
  elev = 7;
  az = 286;
  /** fixed golden hour: low WNW sun, warm and bright */
  static readonly GOLDEN = { elev: 10, az: 282 };
  private lastLive = 0;
  /** overcast (rain, src/world/Weather.ts), 0..1: the sun goes behind a grey lid of cloud */
  overcast = 0;

  update(): void {
    if (this.mode === 'golden') {
      this.elev = TimeOfDay.GOLDEN.elev;
      this.az = TimeOfDay.GOLDEN.az;
    } else if (this.mode === 'live') {
      const now = performance.now();
      if (now - this.lastLive > 5000 || this.lastLive === 0) {
        const s = solarPosition(new Date());
        this.elev = s.elev;
        this.az = s.az;
        this.lastLive = now;
      }
    } else {
      const s = solarPosition(dateForPhillyHour(this.manualHour));
      this.elev = s.elev;
      this.az = s.az;
    }
    this.apply();
  }

  private apply(): void {
    const e = this.elev;
    let k0 = KEYS[0]!;
    let k1 = KEYS[KEYS.length - 1]!;
    for (let i = 0; i < KEYS.length - 1; i++)
      if (e >= KEYS[i]!.e && e <= KEYS[i + 1]!.e) {
        k0 = KEYS[i]!;
        k1 = KEYS[i + 1]!;
      }
    let t = k1.e === k0.e ? 0 : (e - k0.e) / (k1.e - k0.e);
    t = Math.max(0, Math.min(1, t));
    if (e < KEYS[0]!.e) t = 0;
    const set = (c: THREE.Color, a: number[], b: number[]) => {
      const v = lerpArr(a, b, t);
      c.setRGB(v[0]!, v[1]!, v[2]!);
    };
    set(U.uSunColor.value, k0.sun, k1.sun);
    set(U.uSkyAmb.value, k0.sky, k1.sky);
    set(U.uGroundAmb.value, k0.gnd, k1.gnd);
    set(U.uFogColor.value, k0.fog, k1.fog);
    set(U.uZenith.value, k0.zen, k1.zen);
    set(U.uHorizon.value, k0.hor, k1.hor);
    U.uNight.value = k0.night + (k1.night - k0.night) * t;
    U.uFogNear.value = k0.near + (k1.near - k0.near) * t;
    // aerial haze: strongest with a low sun, faint at midday, none at night
    U.uHaze.value = e < -4 ? 0 : 1 - 0.7 * Math.max(0, Math.min(1, (e - 12) / 25));
    U.uFogFar.value = k0.far + (k1.far - k0.far) * t;
    if (this.overcast > 0.001) this.cloudOver(this.overcast);

    // Directional light: the sun, or the moon once the sun is well down.
    if (e > -3) {
      const el = Math.max(e, 1.5) * DEG;
      const a = this.az * DEG;
      U.uSunDir.value.set(Math.sin(a) * Math.cos(el), Math.sin(el), -Math.cos(a) * Math.cos(el)).normalize();
    } else {
      U.uSunDir.value.set(0.35, 0.62, 0.7).normalize();
    }
  }

  /**
   * Rain: the sun's light mostly gone (soft shadows fade with it), the sky's light grey and a little
   * brighter (it's all coming through the cloud now), grey fog drawn in closer, a grey sky.
   */
  private cloudOver(r: number): void {
    const grey = (c: THREE.Color, k: number, tint = [0.96, 0.99, 1.05]) => {
      const l = c.r * 0.3 + c.g * 0.59 + c.b * 0.11;
      c.setRGB(c.r + (l * tint[0]! - c.r) * k, c.g + (l * tint[1]! - c.g) * k, c.b + (l * tint[2]! - c.b) * k);
    };
    const sunL = U.uSunColor.value.r * 0.3 + U.uSunColor.value.g * 0.59 + U.uSunColor.value.b * 0.11;
    U.uSunColor.value.multiplyScalar(1 - 0.88 * r);
    grey(U.uSkyAmb.value, 0.85 * r);
    // what the sun gave the shade comes through the cloud as soft light from everywhere
    U.uSkyAmb.value.multiplyScalar(1 + r * Math.min(0.45, sunL * 0.28));
    grey(U.uGroundAmb.value, 0.8 * r);
    grey(U.uFogColor.value, 0.9 * r);
    U.uFogColor.value.multiplyScalar(1 - 0.12 * r);
    const fog = U.uFogColor.value;
    U.uZenith.value.lerp(new THREE.Color(fog.r * 0.86, fog.g * 0.88, fog.b * 0.92), 0.9 * r);
    U.uHorizon.value.lerp(new THREE.Color(fog.r * 1.02, fog.g * 1.03, fog.b * 1.05), 0.9 * r);
    // (not under 45 m: the haze in fogAt() ramps in from 40 m)
    U.uFogNear.value = Math.max(45, U.uFogNear.value * (1 - 0.75 * r));
    U.uFogFar.value *= 1 - 0.5 * r;
    // a soft veil of rain in the distance
    U.uHaze.value += (1 - U.uHaze.value) * r;
    // after dark the low cloud glows with the city's lights (sodium-orange grey), so the sky and
    // everything wet that reflects it isn't black
    const n = U.uNight.value * r;
    if (n > 0.001) {
      U.uZenith.value.add(new THREE.Color(0.1, 0.075, 0.06).multiplyScalar(n));
      U.uHorizon.value.add(new THREE.Color(0.17, 0.12, 0.08).multiplyScalar(n));
      U.uFogColor.value.add(new THREE.Color(0.08, 0.06, 0.045).multiplyScalar(n));
    }
  }

  /** The hour it is in the game (golden hour counts as ~5:30 PM), for photo mode's slider. */
  hourNow(): number {
    if (this.mode === 'manual') return this.manualHour;
    if (this.mode === 'golden') return 17.5;
    const p = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' }).formatToParts(new Date());
    const h = Number(p.find((x) => x.type === 'hour')?.value ?? 12);
    const m = Number(p.find((x) => x.type === 'minute')?.value ?? 0);
    return h + m / 60;
  }

  /** Label for the HUD/settings, e.g. "6:42 PM" */
  static formatHour(h: number): string {
    const hh = Math.floor(h) % 24;
    const mm = Math.floor((h - Math.floor(h)) * 60);
    const ampm = hh >= 12 ? 'PM' : 'AM';
    const h12 = hh % 12 === 0 ? 12 : hh % 12;
    return `${h12}:${mm.toString().padStart(2, '0')} ${ampm}`;
  }
}
