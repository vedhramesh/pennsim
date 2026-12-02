// Sound, all synthesized with Web Audio (no sample files to license or download):
//   - your footsteps, a different sound on brick, concrete, asphalt, grass / mulch and the bridge
//   - landing from a jump, the scooter's motor whine and tyre rumble, its kickstand clunk
//   - the nearest cars, each a positioned voice: engine note rising with speed, tyre hiss
//   - the crowd round you: a murmur that swells with how many people are near
//   - the city: a low traffic hum, wind, birds in the daytime
//   - the camera shutter in photo mode
//   - rain (R): the hiss of it all round, a patter of nearby drops, drumming on your umbrella;
//     wet tyres hiss louder, steps splash, no birds
// Starts on the intro click (browsers only allow audio after a gesture); suspends when paused.
import * as THREE from 'three';
import { GROUND } from '../../shared/format';

export type Surface = 'brick' | 'concrete' | 'asphalt' | 'soft' | 'deck';

export function surfaceOf(ground: number, onDeck: boolean): Surface {
  if (onDeck) return 'deck';
  if (ground === GROUND.brick) return 'brick';
  if (ground === GROUND.road || ground === GROUND.parking) return 'asphalt';
  if (ground === GROUND.grass || ground === GROUND.mulch || ground === GROUND.pit || ground === GROUND.pitch || ground === GROUND.base) return 'soft';
  return 'concrete';
}

interface CarVoice {
  osc: OscillatorNode;
  osc2: OscillatorNode;
  eng: GainNode;
  lp: BiquadFilterNode;
  hiss: GainNode;
  pan: PannerNode;
  car: number;
}

export interface SoundFrame {
  dt: number;
  listener: THREE.Camera;
  /** you */
  speed: number;
  onGround: boolean;
  vy: number;
  riding: boolean;
  scooterV: number;
  throttle: number;
  surface: Surface;
  /** cars: id, x, y, z, speed (nearest first is not required) */
  cars: { id: number; x: number; y: number; z: number; v: number }[];
  /** people within 18 m of you */
  crowd: number;
  /** how close the nearest street is (m) */
  streetDist: number;
  /** sun above the horizon (0 night .. 1 day) */
  day: number;
  /** how hard it's raining (0..1), and whether you've an umbrella up */
  rain: number;
  umbrella: boolean;
}

const N_CARS = 6;

export class Sound {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private noise!: AudioBuffer;
  private brown!: AudioBuffer;
  private cars: CarVoice[] = [];
  private murmur!: GainNode;
  private hum!: GainNode;
  private wind!: GainNode;
  private rainHiss!: GainNode;
  private rainPatter!: GainNode;
  private rainDrum!: GainNode;
  private rainAmt = 0;
  private windF!: BiquadFilterNode;
  private motor!: GainNode;
  private motorO!: OscillatorNode;
  private motorO2!: OscillatorNode;
  private rumble!: GainNode;
  private rumbleF!: BiquadFilterNode;
  private stepAcc = 0;
  private wasGround = true;
  private lastVy = 0;
  private birdT = 4;
  private windT = 0;
  private volume = 0.7;
  private wanted = true;

  get running(): boolean {
    return !!this.ctx && this.ctx.state === 'running';
  }

  /** Call from a user gesture (the intro click / tap). */
  start(volume: number): void {
    this.volume = volume;
    if (this.ctx) {
      void this.ctx.resume();
      return;
    }
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    const ctx = new AC();
    this.ctx = ctx;
    this.master = ctx.createGain();
    this.master.gain.value = this.volume;
    // a gentle limiter so a pile-up of sounds never clips
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -10;
    comp.ratio.value = 6;
    this.master.connect(comp).connect(ctx.destination);
    this.noise = this.makeNoise(false);
    this.brown = this.makeNoise(true);
    this.buildBeds();
    this.buildScooter();
    for (let i = 0; i < N_CARS; i++) this.cars.push(this.buildCar());
    void ctx.resume();
  }

  setVolume(v: number): void {
    this.volume = v;
    if (this.ctx) this.master.gain.setTargetAtTime(v, this.ctx.currentTime, 0.05);
  }

  /** Menu open / tab hidden: go quiet. */
  setActive(on: boolean): void {
    this.wanted = on;
    if (!this.ctx) return;
    if (on) void this.ctx.resume();
    else void this.ctx.suspend();
  }

  private makeNoise(brown: boolean): AudioBuffer {
    const ctx = this.ctx!;
    const n = ctx.sampleRate * 2;
    const b = ctx.createBuffer(1, n, ctx.sampleRate);
    const d = b.getChannelData(0);
    let last = 0;
    for (let i = 0; i < n; i++) {
      const w = Math.random() * 2 - 1;
      if (brown) {
        last = (last + 0.02 * w) / 1.02;
        d[i] = last * 3.5;
      } else d[i] = w;
    }
    return b;
  }

  private loopNoise(brown = false): AudioBufferSourceNode {
    const s = this.ctx!.createBufferSource();
    s.buffer = brown ? this.brown : this.noise;
    s.loop = true;
    s.loopStart = Math.random();
    s.start(0, Math.random() * 1.5);
    return s;
  }

  private buildBeds(): void {
    const ctx = this.ctx!;
    // the city: a low rumble of traffic you can't see
    const hs = this.loopNoise(true);
    const hf = ctx.createBiquadFilter();
    hf.type = 'lowpass';
    hf.frequency.value = 180;
    this.hum = ctx.createGain();
    this.hum.gain.value = 0;
    hs.connect(hf).connect(this.hum).connect(this.master);
    // wind
    const ws = this.loopNoise(false);
    this.windF = ctx.createBiquadFilter();
    this.windF.type = 'bandpass';
    this.windF.frequency.value = 500;
    this.windF.Q.value = 0.6;
    this.wind = ctx.createGain();
    this.wind.gain.value = 0;
    ws.connect(this.windF).connect(this.wind).connect(this.master);
    // rain: a broad hiss, a closer crackle of drops (noise chopped up by a fast random-ish
    // tremolo), and drumming on an umbrella (lower, thuddier)
    {
      const s = this.loopNoise(false);
      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 900;
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 7500;
      this.rainHiss = ctx.createGain();
      this.rainHiss.gain.value = 0;
      s.connect(hp).connect(lp).connect(this.rainHiss).connect(this.master);
      const chop = (src: AudioNode, rates: number[], depth: number, out: GainNode) => {
        const g = ctx.createGain();
        g.gain.value = 0.5;
        for (const r of rates) {
          const o = ctx.createOscillator();
          o.type = 'square';
          o.frequency.value = r;
          const og = ctx.createGain();
          og.gain.value = depth / rates.length;
          o.connect(og).connect(g.gain);
          o.start();
        }
        src.connect(g).connect(out);
      };
      const ps = this.loopNoise(false);
      const pb = ctx.createBiquadFilter();
      pb.type = 'bandpass';
      pb.frequency.value = 3200;
      pb.Q.value = 0.7;
      this.rainPatter = ctx.createGain();
      this.rainPatter.gain.value = 0;
      this.rainPatter.connect(this.master);
      const pIn = ctx.createGain();
      ps.connect(pb).connect(pIn);
      chop(pIn, [13.1, 17.3, 23.9, 31.7], 0.9, this.rainPatter);
      const ds = this.loopNoise(false);
      const db = ctx.createBiquadFilter();
      db.type = 'bandpass';
      db.frequency.value = 650;
      db.Q.value = 1.4;
      this.rainDrum = ctx.createGain();
      this.rainDrum.gain.value = 0;
      this.rainDrum.connect(this.master);
      const dIn = ctx.createGain();
      ds.connect(db).connect(dIn);
      chop(dIn, [9.3, 14.7, 19.1, 26.3, 37.7], 1.0, this.rainDrum);
    }
    // the crowd: noise through three vowel-ish bands, each pulsing at a talking rhythm
    this.murmur = ctx.createGain();
    this.murmur.gain.value = 0;
    const mlp = ctx.createBiquadFilter();
    mlp.type = 'lowpass';
    mlp.frequency.value = 2200;
    this.murmur.connect(mlp).connect(this.master);
    for (const [f, rate] of [
      [420, 3.1],
      [900, 4.3],
      [1650, 5.2],
      [650, 2.4],
    ] as const) {
      const src = this.loopNoise(false);
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = f;
      bp.Q.value = 3;
      const g = ctx.createGain();
      g.gain.value = 0.5;
      const lfo = ctx.createOscillator();
      lfo.frequency.value = rate;
      const lg = ctx.createGain();
      lg.gain.value = 0.45;
      lfo.connect(lg).connect(g.gain);
      lfo.start();
      src.connect(bp).connect(g).connect(this.murmur);
    }
  }

  private buildScooter(): void {
    const ctx = this.ctx!;
    this.motor = ctx.createGain();
    this.motor.gain.value = 0;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 1800;
    this.motorO = ctx.createOscillator();
    this.motorO.type = 'sawtooth';
    this.motorO2 = ctx.createOscillator();
    this.motorO2.type = 'triangle';
    const g2 = ctx.createGain();
    g2.gain.value = 0.6;
    this.motorO.connect(lp);
    this.motorO2.connect(g2).connect(lp);
    lp.connect(this.motor).connect(this.master);
    this.motorO.start();
    this.motorO2.start();
    const rs = this.loopNoise(false);
    this.rumbleF = ctx.createBiquadFilter();
    this.rumbleF.type = 'lowpass';
    this.rumbleF.frequency.value = 500;
    this.rumble = ctx.createGain();
    this.rumble.gain.value = 0;
    rs.connect(this.rumbleF).connect(this.rumble).connect(this.master);
  }

  private buildCar(): CarVoice {
    const ctx = this.ctx!;
    const pan = ctx.createPanner();
    pan.panningModel = 'equalpower';
    pan.distanceModel = 'inverse';
    pan.refDistance = 5;
    pan.maxDistance = 120;
    pan.rolloffFactor = 1.3;
    pan.connect(this.master);
    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    const osc2 = ctx.createOscillator();
    osc2.type = 'square';
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 300;
    const eng = ctx.createGain();
    eng.gain.value = 0;
    const g2 = ctx.createGain();
    g2.gain.value = 0.35;
    osc.connect(lp);
    osc2.connect(g2).connect(lp);
    lp.connect(eng).connect(pan);
    osc.start();
    osc2.start();
    const ns = this.loopNoise(false);
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 900;
    bp.Q.value = 0.7;
    const hiss = ctx.createGain();
    hiss.gain.value = 0;
    ns.connect(bp).connect(hiss).connect(pan);
    return { osc, osc2, eng, lp, hiss, pan, car: -1 };
  }

  // ---------------------------------------------------------------- one-shots

  private burst(opts: { type: BiquadFilterType; f: number; q?: number; gain: number; dur: number; at?: number; thump?: number }): void {
    const ctx = this.ctx!;
    const t = (opts.at ?? ctx.currentTime) + 0.001;
    const s = ctx.createBufferSource();
    s.buffer = this.noise;
    const f = ctx.createBiquadFilter();
    f.type = opts.type;
    f.frequency.value = opts.f;
    f.Q.value = opts.q ?? 1;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(opts.gain, t + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0008, t + opts.dur);
    s.connect(f).connect(g).connect(this.master);
    s.start(t, Math.random() * 1.8, opts.dur + 0.05);
    if (opts.thump) {
      const o = ctx.createOscillator();
      o.frequency.setValueAtTime(opts.thump, t);
      o.frequency.exponentialRampToValueAtTime(opts.thump * 0.55, t + 0.08);
      const og = ctx.createGain();
      og.gain.setValueAtTime(opts.gain * 0.9, t);
      og.gain.exponentialRampToValueAtTime(0.0008, t + 0.09);
      o.connect(og).connect(this.master);
      o.start(t);
      o.stop(t + 0.12);
    }
  }

  private step(surface: Surface, run: boolean): void {
    const v = 0.85 + Math.random() * 0.3;
    const k = run ? 1.35 : 1;
    // wet ground: a little splash on top of the step
    if (this.rainAmt > 0.3 && surface !== 'soft') this.burst({ type: 'highpass', f: 2400 * v, gain: 0.1 * k * this.rainAmt, dur: 0.12 });
    switch (surface) {
      case 'brick':
        this.burst({ type: 'bandpass', f: 1100 * v, q: 1.4, gain: 0.32 * k, dur: 0.07, thump: 140 * v });
        break;
      case 'deck':
        this.burst({ type: 'bandpass', f: 850 * v, q: 1.2, gain: 0.3 * k, dur: 0.09, thump: 95 * v });
        break;
      case 'asphalt':
        this.burst({ type: 'bandpass', f: 1500 * v, q: 0.9, gain: 0.22 * k, dur: 0.06, thump: 120 * v });
        break;
      case 'soft':
        this.burst({ type: 'lowpass', f: 700 * v, gain: 0.16 * k, dur: 0.13 });
        this.burst({ type: 'highpass', f: 3500 * v, gain: 0.05 * k, dur: 0.1 }); // dry leaves and grass
        break;
      default:
        this.burst({ type: 'bandpass', f: 1900 * v, q: 1.1, gain: 0.26 * k, dur: 0.05, thump: 150 * v });
    }
  }

  /** The kickstand going up or down. */
  clunk(): void {
    if (!this.running) return;
    this.burst({ type: 'bandpass', f: 2600, q: 4, gain: 0.25, dur: 0.05 });
    this.burst({ type: 'bandpass', f: 600, q: 2, gain: 0.2, dur: 0.12, at: this.ctx!.currentTime + 0.05, thump: 90 });
  }

  /** Camera shutter. */
  shutter(): void {
    if (!this.running) return;
    const t = this.ctx!.currentTime;
    this.burst({ type: 'highpass', f: 3000, gain: 0.35, dur: 0.035, at: t });
    this.burst({ type: 'bandpass', f: 1400, q: 2, gain: 0.3, dur: 0.05, at: t + 0.07 });
  }

  private bird(): void {
    const ctx = this.ctx!;
    const t0 = ctx.currentTime;
    const n = 2 + Math.floor(Math.random() * 4);
    const base = 2600 + Math.random() * 2200;
    const pan = ctx.createStereoPanner();
    pan.pan.value = Math.random() * 1.6 - 0.8;
    pan.connect(this.master);
    for (let i = 0; i < n; i++) {
      const t = t0 + i * (0.09 + Math.random() * 0.06);
      const o = ctx.createOscillator();
      o.type = 'sine';
      o.frequency.setValueAtTime(base * (0.9 + Math.random() * 0.2), t);
      o.frequency.exponentialRampToValueAtTime(base * (1.25 + Math.random() * 0.3), t + 0.05);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(0.045, t + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0005, t + 0.07);
      o.connect(g).connect(pan);
      o.start(t);
      o.stop(t + 0.09);
    }
  }

  // ---------------------------------------------------------------- per frame

  update(f: SoundFrame): void {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running' || !this.wanted) return;
    const t = ctx.currentTime;
    const ramp = (p: AudioParam, v: number, tc = 0.08) => p.setTargetAtTime(v, t, tc);

    // listener = the camera
    const L = ctx.listener;
    const cam = f.listener;
    const fw = new THREE.Vector3(0, 0, -1).applyQuaternion(cam.quaternion);
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(cam.quaternion);
    if (L.positionX) {
      L.positionX.setValueAtTime(cam.position.x, t);
      L.positionY.setValueAtTime(cam.position.y, t);
      L.positionZ.setValueAtTime(cam.position.z, t);
      L.forwardX.setValueAtTime(fw.x, t);
      L.forwardY.setValueAtTime(fw.y, t);
      L.forwardZ.setValueAtTime(fw.z, t);
      L.upX.setValueAtTime(up.x, t);
      L.upY.setValueAtTime(up.y, t);
      L.upZ.setValueAtTime(up.z, t);
    } else {
      L.setPosition(cam.position.x, cam.position.y, cam.position.z);
      L.setOrientation(fw.x, fw.y, fw.z, up.x, up.y, up.z);
    }

    // footsteps: one every stride (walking ~0.75 m, running ~1.9 m)
    if (!f.riding && f.onGround && f.speed > 0.4) {
      const run = f.speed > 4;
      this.stepAcc += f.speed * f.dt;
      const stride = run ? 1.9 : 0.75;
      if (this.stepAcc >= stride) {
        this.stepAcc -= stride;
        this.step(f.surface, run);
      }
    } else this.stepAcc = 0.5;
    // landing
    if (f.onGround && !this.wasGround && this.lastVy < -3 && !f.riding) {
      const k = Math.min(1, -this.lastVy / 9);
      this.burst({ type: 'lowpass', f: 900, gain: 0.35 * k + 0.1, dur: 0.14, thump: 85 });
      this.step(f.surface, true);
    }
    this.wasGround = f.onGround;
    this.lastVy = f.vy;

    // scooter: motor whine that climbs with speed and works harder on the throttle, tyre rumble
    const sv = f.riding ? Math.abs(f.scooterV) : 0;
    ramp(this.motor.gain, f.riding ? Math.min(0.09, 0.012 + sv * 0.004 + Math.max(0, f.throttle) * 0.03 * Math.min(1, sv / 2 + 0.3)) : 0, 0.06);
    ramp(this.motorO.frequency, 160 + sv * 48, 0.05);
    ramp(this.motorO2.frequency, 320 + sv * 96, 0.05);
    const rough = f.surface === 'brick' ? 1.6 : f.surface === 'soft' ? 1.3 : f.surface === 'deck' ? 1.2 : 0.8;
    ramp(this.rumble.gain, f.riding ? Math.min(0.22, sv * 0.016 * rough) : 0, 0.06);
    ramp(this.rumbleF.frequency, f.surface === 'brick' ? 380 + sv * 25 : 650 + sv * 30, 0.1);

    // cars: give the voices to the nearest moving cars
    const near = f.cars
      .map((c) => ({ ...c, d: Math.hypot(c.x - cam.position.x, c.z - cam.position.z) }))
      .filter((c) => c.d < 110)
      .sort((a, b) => a.d - b.d)
      .slice(0, N_CARS);
    const taken = new Set<number>();
    for (const v of this.cars) {
      const c = near.find((q) => q.id === v.car);
      if (c) taken.add(c.id);
      else v.car = -1;
    }
    for (const c of near) {
      if (taken.has(c.id)) continue;
      const v = this.cars.find((q) => q.car < 0);
      if (!v) break;
      v.car = c.id;
      taken.add(c.id);
      // a free voice starts silent wherever its new car is
      v.eng.gain.setValueAtTime(0, t);
      v.hiss.gain.setValueAtTime(0, t);
    }
    for (const v of this.cars) {
      const c = near.find((q) => q.id === v.car);
      if (!c) {
        ramp(v.eng.gain, 0, 0.2);
        ramp(v.hiss.gain, 0, 0.2);
        continue;
      }
      if (v.pan.positionX) {
        ramp(v.pan.positionX, c.x, 0.05);
        ramp(v.pan.positionY, c.y + 0.5, 0.05);
        ramp(v.pan.positionZ, c.z, 0.05);
      } else v.pan.setPosition(c.x, c.y + 0.5, c.z);
      const rpm = 32 + (c.v % 6) * 7 + c.v * 2.2; // shifts gear about every 6 m/s
      ramp(v.osc.frequency, rpm, 0.15);
      ramp(v.osc2.frequency, rpm * 1.5, 0.15);
      ramp(v.lp.frequency, 220 + c.v * 30, 0.2);
      ramp(v.eng.gain, 0.12 + Math.min(0.12, c.v * 0.01), 0.15);
      ramp(v.hiss.gain, Math.min(0.2, c.v * 0.018) * (1 + 1.6 * f.rain), 0.15);
    }

    // the crowd, the city hum (louder near streets), wind gusts, birds by day
    ramp(this.murmur.gain, Math.min(0.12, Math.sqrt(f.crowd) * 0.022), 0.5);
    ramp(this.hum.gain, 0.05 + 0.1 * Math.max(0, 1 - f.streetDist / 80), 0.8);
    this.windT += f.dt;
    const gust = 0.5 + 0.5 * Math.sin(this.windT * 0.21) * Math.sin(this.windT * 0.077 + 1);
    ramp(this.wind.gain, 0.02 + 0.035 * gust + (f.riding ? sv * 0.004 : 0), 0.5);
    ramp(this.windF.frequency, 380 + gust * 420 + sv * 40, 0.5);
    this.birdT -= f.dt;
    if (this.birdT <= 0) {
      this.birdT = 3 + Math.random() * 9;
      if (f.day > 0.2 && f.streetDist > 25 && f.rain < 0.2 && Math.random() < 0.8) this.bird();
    }
    // rain
    this.rainAmt = f.rain;
    ramp(this.rainHiss.gain, 0.11 * f.rain, 0.4);
    ramp(this.rainPatter.gain, 0.07 * f.rain, 0.4);
    ramp(this.rainDrum.gain, f.umbrella ? 0.1 * f.rain : 0, 0.3);
  }
}
