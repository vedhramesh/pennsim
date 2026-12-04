import { baseUnder, groundAt, groundTypeAt, heightAt, liftRange, loadTerrain, onDeck, surfaceAt, terrainMin } from '../world/terrain';
import { Sound, surfaceOf } from '../audio/Sound';
import { setFacadeTable } from '../render/materials';
import { setInlays, setNoExtend } from '../world/walks';
import { buildSigns } from '../world/signs';
import { GrassField } from '../world/grass';
import { loadSkyline } from '../world/skyline';
import * as THREE from 'three';
import { GROUND, type Manifest } from '../../shared/format';
import { HERO_BUILDERS, PLACEMENT_BUILDERS, heroHints } from '../hero';
import { loadGlb } from '../hero/glb';
import type { FacadeInfo } from '../hero/types';
import { CollisionWorld } from '../physics/CollisionWorld';
import { Character } from '../player/Character';
import { Controller } from '../player/Controller';
import { FollowCamera } from '../player/FollowCamera';
import { Input } from '../player/Input';
import { makeGroundMaterial, makeLitMaterial, makeSkyMaterial, U } from '../render/materials';
import { Ps2Pipeline, type RenderMode } from '../render/Ps2Pipeline';
import { SunShadows, castShadows } from '../render/shadows';
import { People } from '../traffic/People';
import { Traffic } from '../traffic/Traffic';
import { ParkedScooters, RideScooter, type ParkedScooter } from '../player/Scooter';
import type { RideTargets } from '../player/Human';
import { Leaves } from '../world/leaves';
import { OUTFITS, playerOutfit, type OutfitId, type Style } from '../player/Human';
import { Minimap } from '../ui/Minimap';
import { ChunkManager } from '../world/ChunkManager';
import { ColBuilder } from '../world/GeoBuilder';
import { LitBuilder } from '../world/LitBuilder';
import { fetchBundle, fetchJson } from '../world/loader';
import { Weather } from '../world/Weather';
import { UMBRELLA_PENN } from '../player/Human';
import { TimeOfDay } from '../world/TimeOfDay';
import { params, saveSettings, type Settings } from './settings';

export class Game {
  readonly pipeline: Ps2Pipeline;
  readonly scene = new THREE.Scene();
  private readonly grass = new GrassField();
  private baseGround!: THREE.Mesh;
  readonly camera = new THREE.PerspectiveCamera(62, 1, 0.45, 1600);
  readonly time = new TimeOfDay();
  readonly collision = new CollisionWorld();
  readonly chunks: ChunkManager;
  readonly traffic: Traffic;
  readonly people: People;
  readonly leaves = new Leaves();
  readonly scooters = new ParkedScooters();
  private readonly rideScooter = new RideScooter();
  /** the scooter you're on (taken from where it stood), or null on foot */
  private onScooter: ParkedScooter | null = null;
  private readonly rideT: RideTargets = {
    feet: [new THREE.Vector3(), new THREE.Vector3()],
    grips: [new THREE.Vector3(), new THREE.Vector3()],
    hips: new THREE.Vector3(0, 1.04, -0.04),
    lean: 0.15,
  };
  private rideLean = 0;
  readonly sound = new Sound();
  private streetT = 0;
  private streetDist = 100;
  /** photo mode: a free camera, the world can be frozen, you can be hidden */
  photo = false;
  private photoFreeze = false;
  private photoHide = false;
  private photoYaw = 0;
  private photoPitch = 0;
  private readonly photoPos = new THREE.Vector3();
  private photoTime: { mode: TimeOfDay['mode']; hour: number } | null = null;
  private shotPending = false;
  private seeTo = new THREE.Vector3();
  private lastFacing = 0;
  private lookHold = 0;
  private readonly frustum = new THREE.Frustum();
  private readonly viewM = new THREE.Matrix4();
  private readonly viewS = new THREE.Sphere();
  readonly input: Input;
  readonly controller: Controller;
  readonly character: Character;
  readonly shadows = new SunShadows();
  readonly follow: FollowCamera;
  readonly minimap: Minimap;
  private timer = new THREE.Timer();
  private sky: THREE.Mesh;
  private debugTop = params.get('debug') === 'top';
  private topCam: THREE.OrthographicCamera | null = null;
  private paused = false;
  private bigMapOpen = false;
  private labelTimer = 0;
  private currentLabel = '';
  private fpsAcc = { t: 0, n: 0, fps: 0 };
  private placements: { x: number; z: number; label?: string }[] = [];
  private tmpF = new THREE.Vector3();
  private tmpR = new THREE.Vector3();
  private tmpDir = new THREE.Vector3();
  /** rain (R): src/world/Weather.ts */
  readonly weather: Weather;

  constructor(private canvas: HTMLCanvasElement, readonly manifest: Manifest, readonly settings: Settings) {
    this.pipeline = new Ps2Pipeline(canvas);
    const look = (params.get('look') as RenderMode | null) ?? (params.get('crisp') === '1' ? 'hd' : settings.look);
    this.pipeline.mode = this.debugTop ? 'hd' : look === 'hd' ? 'hd' : 'ps2';
    this.shadows.enabled = params.has('shadows') ? params.get('shadows') !== '0' : settings.shadows;
    this.character = new Character(playerOutfit(params.get('outfit') ?? settings.outfit), params.has('skin') ? Number(params.get('skin')) : settings.skin, this.style());
    this.configureShadows();
    this.collision.setBoundary(manifest.playable);
    if (manifest.quad) heroHints.quad = manifest.quad;
    this.chunks = new ChunkManager(manifest, this.collision);
    this.scene.add(this.chunks.root);
    const mobile = matchMedia('(pointer: coarse)').matches;
    this.traffic = new Traffic(mobile);
    this.people = new People(mobile);
    this.scene.add(this.traffic.group, this.people.group, this.leaves.mesh, this.scooters.group);
    this.weather = new Weather(manifest, mobile);
    this.scene.add(this.weather.group);
    if (params.get('rain') === '1') {
      // start in it (photos, tests): already wet, puddles full
      this.weather.set(true);
      this.weather.rain = this.weather.wet = this.weather.puddle = this.weather.sky = 1;
    }
    this.rideScooter.root.visible = false;
    this.character.root.add(this.rideScooter.root);
    this.scene.add(this.grass.mesh);
    this.input = new Input(canvas);
    this.input.sensitivity = settings.sensitivity;
    this.input.invertY = settings.invertY;
    this.controller = new Controller(this.collision);
    this.follow = new FollowCamera(this.camera, this.collision);
    this.minimap = new Minimap(document.getElementById('minimap') as HTMLCanvasElement, document.getElementById('bigmap-canvas') as HTMLCanvasElement, manifest);
    this.minimap.onTeleport = (x, z) => this.teleportTo(x, z);
    this.minimap.wireBigMap();

    // time of day
    this.time.mode = settings.timeMode;
    this.time.manualHour = settings.manualHour;
    if (params.has('hour')) {
      this.time.mode = 'manual';
      this.time.manualHour = Number(params.get('hour'));
    }
    if (params.get('time') === 'golden' || params.get('time') === 'live') this.time.mode = params.get('time') as Settings['timeMode'];

    // sky dome
    this.sky = new THREE.Mesh(new THREE.SphereGeometry(1000, 24, 12), makeSkyMaterial());
    this.sky.frustumCulled = false;
    this.sky.renderOrder = -10;
    this.scene.add(this.sky);

    // ground plane under everything so the world never ends in a void
    const b = manifest.bounds;
    const pad = 1400;
    const plane = new THREE.PlaneGeometry(b.maxX - b.minX + pad * 2, b.maxZ - b.minZ + pad * 2, 1, 1);
    plane.rotateX(-Math.PI / 2);
    plane.translate((b.minX + b.maxX) / 2, -0.45, (b.minZ + b.maxZ) / 2);
    plane.setAttribute('aType', new THREE.Float32BufferAttribute(new Float32Array(plane.getAttribute('position').count).fill(0), 1));
    const baseMat = makeGroundMaterial();
    baseMat.polygonOffset = true;
    baseMat.polygonOffsetFactor = 2;
    baseMat.polygonOffsetUnits = 8;
    const ground = (this.baseGround = new THREE.Mesh(plane, baseMat));
    ground.renderOrder = -2;
    ground.frustumCulled = false;
    this.scene.add(ground);

    this.scene.add(this.character.root, this.character.shadowMesh);
    window.addEventListener('resize', () => this.resize());
    this.resize();
  }

  async start(progress: (f: number, msg: string) => void): Promise<void> {
    progress(0.05, 'Loading map...');
    try {
      const assets = await fetchJson<{ facades?: Record<string, FacadeInfo[]>; hero?: string[]; statues?: string[]; credits?: string[] }>('assets-manifest.json');
      this.chunks.facades = assets.facades ?? {};
      const credits = document.getElementById('photo-credits');
      const list = Object.values(assets.facades ?? {}).flat().filter((f) => f.credit);
      if (credits && list.length) {
        credits.classList.remove('hidden');
        credits.innerHTML = '<b>Facade photos</b> (Wikimedia Commons, modified):<br>' +
          list
            .map((f) => {
              const c = f.credit!;
              const esc = (s: string) => s.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]!);
              return `<a href="${esc(c.source)}" target="_blank" rel="noopener">${esc(c.title ?? 'photo')}</a> by ${esc(c.author)}, ${esc(c.license)}`;
            })
            .join('<br>');
      }
      for (const s of assets.hero ?? []) heroHints.glbHeroes.add(s);
      for (const s of assets.statues ?? []) heroHints.glbStatues.add(s);
    } catch {
      /* no processed assets yet */
    }
    await this.minimap.load().catch((e) => console.warn('minimap failed', e));
    await loadTerrain(this.manifest);
    await this.loadContactShadows();
    loadSkyline(this.manifest).then((m) => m && this.scene.add(m), (e) => console.warn('skyline failed', e));
    const fac = this.manifest.facades;
    if (fac) setFacadeTable(fac.width, fac.rows, fac.data, [this.chunks.buildingMat]);
    // cars, signals, people (needs the street data; the walk goes on without it if it fails)
    this.traffic.load(this.manifest).then(
      () => {
        this.people.setNetwork(this.traffic.walks);
        this.scooters.load(this.traffic.bikes);
        // one waiting for you where you start: just off to your right, pointing the way you face
        const c = this.controller;
        this.scooters.put({ x: c.position.x - Math.cos(c.facing) * 1.2, z: c.position.z + Math.sin(c.facing) * 1.2, h: c.facing, colour: Math.floor(Math.random() * 7), y: c.position.y + 0.05 });
        this.traffic.group.traverse((o) => o.userData.caster && castShadows(o));
        this.scooters.group.traverse((o) => o.userData.caster && castShadows(o));
      },
      (e) => console.warn('traffic failed', e),
    );
    this.baseGround.position.y = Math.min(0, terrainMin() - 0.6);
    const turf = this.manifest.placements.find((p) => p.kind === 'turf');
    if (turf) heroHints.fieldCenter = [turf.x, turf.z];
    this.buildPlacements();
    this.loadGlbOverrides();

    // spawn
    let { x, z, heading } = this.manifest.spawn;
    const pos = params.get('pos')?.split(',').map(Number);
    if (pos && pos.length >= 2 && pos.every(Number.isFinite)) {
      x = pos[0]!;
      z = pos[1]!;
      if (pos.length >= 3) heading = (pos[2]! * Math.PI) / 180;
      // pos=x,z,deg,y — y drops you from that height (handy for testing the bridge deck)
    }
    this.controller.teleport(x, pos && pos.length >= 4 && Number.isFinite(pos[3]) ? pos[3]! : surfaceAt(x, z), z);
    this.controller.facing = Math.PI - heading; // model faces +z at 0
    this.follow.yaw = -heading;
    const cam = params.get('cam')?.split(',').map(Number);
    if (cam && cam.every(Number.isFinite)) {
      if (cam.length >= 1) this.follow.yaw = (-cam[0]! * Math.PI) / 180;
      if (cam.length >= 2) this.follow.pitch = (cam[1]! * Math.PI) / 180;
      if (cam.length >= 3) this.follow.distance = cam[2]!;
    }

    if (this.debugTop) {
      this.setupTopDown();
      this.chunks.loadRadius = 99999;
      this.chunks.unloadRadius = 99999;
      await this.chunks.preload(0, 0, 99999, (f) => progress(0.15 + f * 0.85, 'Loading every chunk (debug view)...'));
    } else {
      await this.chunks.preload(x, z, 420, (f) => progress(0.15 + f * 0.85, 'Building campus...'));
    }
    progress(1, 'Done');

    this.input.onMenu = () => (this.photo ? this.togglePhoto(false) : this.bigMapOpen ? this.toggleBigMap(false) : this.toggleMenu());
    this.input.onMap = () => this.toggleBigMap();
    this.input.onFilter = () => this.toggleFilter();
    this.input.onPhoto = () => this.togglePhoto();
    this.input.onFly = () => this.toggleFly();
    this.input.onRain = () => this.toggleRain();
    this.input.onShutter = () => {
      if (this.photo) this.snap();
      else if (!this.paused) this.onEnter?.();
    };
    this.input.onHide = () => {
      if (this.photo) this.setPhotoHide(!this.photoHide);
    };
    document.addEventListener('visibilitychange', () => this.sound.setActive(!document.hidden && !this.paused));
    this.timer.connect(document);
    this.loop();
  }

  /** Contact-shadow map (baked at build time) round the feet of buildings. */
  private async loadContactShadows(): Promise<void> {
    if (!this.manifest.ao) return;
    try {
      const b = await fetchBundle<{ x0: number; z0: number; cell: number; w: number; h: number }>(this.manifest.ao.url);
      const t = new THREE.DataTexture(b.arrays.ao as Uint8Array, b.meta.w, b.meta.h, THREE.RedFormat, THREE.UnsignedByteType);
      t.minFilter = THREE.LinearFilter;
      t.magFilter = THREE.LinearFilter;
      t.needsUpdate = true;
      U.uAO.value = t;
      U.uAOBox.value.set(b.meta.x0, b.meta.z0, b.meta.w * b.meta.cell, b.meta.h * b.meta.cell);
      U.uAOOn.value = 1;
    } catch (e) {
      console.warn('contact shadows failed', e);
    }
  }

  private buildPlacements(): void {
    const ends: [number, number][] = [];
    for (const p of this.manifest.placements) {
      if (p.kind !== 'locustBridge') continue;
      const L = Number((p.label ?? '112').split('|')[0]) || 112;
      ends.push([p.x + Math.cos(p.rot) * L / 2, p.z + Math.sin(p.rot) * L / 2], [p.x - Math.cos(p.rot) * L / 2, p.z - Math.sin(p.rot) * L / 2]);
    }
    setNoExtend(ends);
    // the compass is set into Locust's paving: a walk crossing it (37th Street's) dips under Locust
    // within 6.2 m, so its ribbon (3.5 m half-width) comes back up just outside Locust's 5 m
    // half-width instead of rising through the bricks or the stone
    setInlays(this.manifest.placements.filter((p) => p.kind === 'compass').map((p) => [p.x, p.z, 6.2] as [number, number, number]));
    const lit = new LitBuilder();
    const col = new ColBuilder();
    for (const p of this.manifest.placements) {
      const b = PLACEMENT_BUILDERS[p.kind];
      // placard text only: some kinds carry numbers in their label (bridge length, compass bearing, model scale)
      this.placements.push({ x: p.x, z: p.z, label: p.label && /[a-z]/i.test(p.label) && p.kind !== 'locustBridge' ? p.label : undefined });
      if (!b || heroHints.glbStatues.has(p.slug)) continue;
      const extras: THREE.Object3D[] = [];
      const l0 = lit.pos.length;
      const c0 = col.pos.length;
      try {
        b({ x: p.x, z: p.z, rot: p.rot, label: p.label, poly: p.poly, profile: p.profile, gaps: p.gaps, lit, col, extras });
      } catch (e) {
        console.warn('placement failed', p.slug, e);
      }
      // statues sit on the ground at their spot; the bridge handles its own heights
      if (p.kind !== 'locustBridge') {
        const y = p.poly ? baseUnder(p.poly) : heightAt(p.x, p.z);
        liftRange(lit.pos, l0, y);
        liftRange(col.pos, c0, y);
        for (const o of extras) o.position.y += y;
      }
      for (const o of extras) {
        castShadows(o);
        this.scene.add(o);
      }
    }
    // lettering on buildings, from photos
    for (const o of buildSigns(this.manifest.signs ?? [], lit, col)) this.scene.add(o);
    if (!lit.empty) {
      const pm = new THREE.Mesh(lit.toGeometry(), makeLitMaterial({ side: THREE.DoubleSide }));
      castShadows(pm);
      this.scene.add(pm);
    }
    const cg = col.toGeometry();
    if (cg) this.collision.add('placements', cg);
  }

  /** Drop-in models from assets/hero/<slug>.glb and assets/statues/<slug>.glb (origin = the footprint/placement point). */
  private loadGlbOverrides(): void {
    for (const h of this.manifest.heroes) {
      if (!heroHints.glbHeroes.has(h.slug)) continue;
      loadGlb(`hero/${h.slug}.glb`).then((o) => {
        o.position.set(h.x, heightAt(h.x, h.z), h.z);
        castShadows(o);
        this.scene.add(o);
      }, (e) => console.warn('hero glb failed', h.slug, e));
    }
    for (const p of this.manifest.placements) {
      if (!heroHints.glbStatues.has(p.slug)) continue;
      loadGlb(`statues/${p.slug}.glb`).then((o) => {
        o.position.set(p.x, heightAt(p.x, p.z), p.z);
        o.rotation.y = Math.PI - p.rot;
        castShadows(o);
        this.scene.add(o);
      }, (e) => console.warn('statue glb failed', p.slug, e));
    }
  }

  private setupTopDown(): void {
    const v = params.get('view')?.split(',').map(Number);
    const b = v && v.length === 4 && v.every(Number.isFinite) ? { minX: v[0]!, minZ: v[1]!, maxX: v[2]!, maxZ: v[3]! } : this.manifest.bounds;
    const w = b.maxX - b.minX;
    const h = b.maxZ - b.minZ;
    const cam = new THREE.OrthographicCamera(-w / 2, w / 2, h / 2, -h / 2, 1, 3000);
    cam.position.set((b.minX + b.maxX) / 2, 1500, (b.minZ + b.maxZ) / 2);
    cam.up.set(0, 0, -1);
    cam.lookAt(cam.position.x, 0, cam.position.z);
    this.topCam = cam;
    const line = (pts: [number, number][], color: number, y: number) => {
      const g = new THREE.BufferGeometry().setFromPoints(pts.map(([x, z]) => new THREE.Vector3(x, y, z)));
      const l = new THREE.LineLoop(g, new THREE.LineBasicMaterial({ color }));
      this.scene.add(l);
    };
    for (const r of this.manifest.playable) line(r, 0xff2020, 300);
    line(this.manifest.bufferOuter, 0xffd000, 300);
    const s = this.manifest.chunkSize;
    const grid: THREE.Vector3[] = [];
    for (let x = Math.floor(b.minX / s) * s; x <= b.maxX; x += s) grid.push(new THREE.Vector3(x, 299, b.minZ), new THREE.Vector3(x, 299, b.maxZ));
    for (let z = Math.floor(b.minZ / s) * s; z <= b.maxZ; z += s) grid.push(new THREE.Vector3(b.minX, 299, z), new THREE.Vector3(b.maxX, 299, z));
    this.scene.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(grid), new THREE.LineBasicMaterial({ color: 0x4060ff, transparent: true, opacity: 0.35 })));
    // origin + spawn markers
    const mk = (x: number, z: number, color: number, r = 6) => {
      const m = new THREE.Mesh(new THREE.CircleGeometry(r, 12).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color }));
      m.position.set(x, 301, z);
      this.scene.add(m);
    };
    mk(0, 0, 0xffffff);
    mk(this.manifest.spawn.x, this.manifest.spawn.z, 0x00ff66);
    for (const p of this.manifest.placements) mk(p.x, p.z, 0xff00ff, 4);
    this.character.root.visible = false;
  }

  resize(): void {
    const w = this.canvas.clientWidth || window.innerWidth;
    const h = this.canvas.clientHeight || window.innerHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    if (this.topCam) {
      const v = params.get('view')?.split(',').map(Number);
      const b = v && v.length === 4 && v.every(Number.isFinite) ? { minX: v[0]!, minZ: v[1]!, maxX: v[2]!, maxZ: v[3]! } : this.manifest.bounds;
      const bw = b.maxX - b.minX;
      const bh = b.maxZ - b.minZ;
      const a = w / h;
      const hw = Math.max(bw, bh * a) / 2;
      const hh = hw / a;
      Object.assign(this.topCam, { left: -hw, right: hw, top: hh, bottom: -hh });
      this.topCam.position.set((b.minX + b.maxX) / 2, 1500, (b.minZ + b.maxZ) / 2);
      this.topCam.updateProjectionMatrix();
    }
    this.pipeline.resize(w, h, true);
  }

  setLook(mode: RenderMode): void {
    this.pipeline.setMode(mode);
    this.settings.look = this.pipeline.mode;
    this.configureShadows();
    saveSettings(this.settings);
    this.onLook?.(this.pipeline.mode);
  }

  /** F (or the switch on phones): the PS2 filter on / off */
  toggleFilter(): void {
    this.setLook(this.pipeline.mode === 'ps2' ? 'hd' : 'ps2');
  }

  /** tells the menu and the phone switch when the look changes */
  onLook: ((mode: RenderMode) => void) | null = null;

  setShadows(on: boolean): void {
    this.settings.shadows = on;
    this.shadows.enabled = on;
    saveSettings(this.settings);
  }

  /** your body and hair, from the settings */
  style(): Style {
    const s = this.settings;
    return { body: s.body ?? 0, hair: s.hair ?? 0, hairColor: s.hairColor ?? 0 };
  }

  setOutfit(outfit: OutfitId, skin: number, style: Style = this.style()): void {
    this.settings.outfit = outfit;
    this.settings.skin = skin;
    this.settings.body = style.body;
    this.settings.hair = style.hair;
    this.settings.hairColor = style.hairColor;
    this.character.setLook(outfit, skin, style);
    saveSettings(this.settings);
    this.onLookChange?.();
  }

  // ---- multiplayer hooks (src/main.ts wires them to src/net)
  /** Enter outside photo mode (opens chat) */
  onEnter: (() => void) | null = null;
  /** you changed clothes */
  onLookChange: (() => void) | null = null;
  /** every frame, before drawing */
  readonly frameHooks: ((dt: number) => void)[] = [];
  private netPrev = new THREE.Vector3();
  private netV = new THREE.Vector3();
  private netInit = false;
  /** You, for the other players: [x, y, z, facing, vx, vy, vz, flags] (shared/mp.ts). */
  private netT = 0;
  netState(_dt: number): number[] {
    const c = this.controller;
    const p = c.position;
    // real time between frames (the others carry you along in real time, so a stutter or a slowed
    // simulation mustn't make your speed look wrong)
    const now = performance.now();
    const dt = (now - this.netT) / 1000;
    this.netT = now;
    if (!this.netInit || dt <= 0 || dt > 1) {
      this.netPrev.copy(p);
      this.netInit = true;
    } else {
      // your actual velocity (whatever's moving you: walking, a scooter, flying, a teleport)
      const vx = (p.x - this.netPrev.x) / dt;
      const vy = (p.y - this.netPrev.y) / dt;
      const vz = (p.z - this.netPrev.z) / dt;
      const k = 1 - Math.exp(-dt * 12);
      if (Math.hypot(vx, vz) > 40) this.netV.set(0, 0, 0);
      else this.netV.set(this.netV.x + (vx - this.netV.x) * k, this.netV.y + (vy - this.netV.y) * k, this.netV.z + (vz - this.netV.z) * k);
      this.netPrev.copy(p);
    }
    const still = Math.hypot(this.netV.x, this.netV.z) < 0.08;
    const flags = (c.onGround ? 1 : 0) | (c.flying ? 2 : 0) | (this.onScooter ? 4 : 0);
    return [p.x, p.y, p.z, c.facing, still ? 0 : this.netV.x, Math.abs(this.netV.y) < 0.08 ? 0 : this.netV.y, still ? 0 : this.netV.z, flags];
  }
  /** [outfit, skin, body, hair, hair colour] for the other players (shared/mp.ts) */
  netLook(): number[] {
    const st = this.style();
    return [Math.max(0, OUTFITS.findIndex((o) => o.id === this.settings.outfit)), this.settings.skin, st.body, st.hair, st.hairColor];
  }

  /** shadow map size / reach per look; phones get the cheaper map */
  private configureShadows(): void {
    const touch = matchMedia('(pointer: coarse)').matches;
    const m = this.pipeline.mode;
    if (m === 'ps2') this.shadows.configure(1024, 55, 2);
    else this.shadows.configure(touch ? 1024 : 2048, m === 'hd' ? 90 : 75, 1);
  }

  // ---------------------------------------------------------------- photo mode
  /** P (or the camera button): a free camera for screenshots. Esc / P again to leave. */
  togglePhoto(force?: boolean): void {
    const on = force ?? !this.photo;
    if (on === this.photo || this.paused) return;
    this.photo = on;
    this.input.photo = on;
    document.body.classList.toggle('photo', on);
    document.getElementById('photo-ui')!.classList.toggle('hidden', !on);
    if (on) {
      this.photoPos.copy(this.camera.position);
      const e = new THREE.Euler().setFromQuaternion(this.camera.quaternion, 'YXZ');
      this.photoYaw = e.y;
      this.photoPitch = e.x;
      this.photoTime = { mode: this.time.mode, hour: this.time.manualHour };
      const hour = document.getElementById('ph-time') as HTMLInputElement;
      hour.value = String(this.time.hourNow());
      (document.getElementById('ph-fov') as HTMLInputElement).value = String(this.camera.fov);
    } else {
      this.setPhotoFreeze(false);
      this.setPhotoHide(false);
      this.camera.fov = 62;
      this.camera.updateProjectionMatrix();
      if (this.photoTime) {
        this.time.mode = this.photoTime.mode;
        this.time.manualHour = this.photoTime.hour;
      }
      this.photoTime = null;
    }
  }

  setPhotoFreeze(on: boolean): void {
    this.photoFreeze = on;
    document.getElementById('ph-freeze')?.classList.toggle('on', on);
  }

  setPhotoHide(on: boolean): void {
    this.photoHide = on;
    this.character.root.visible = !on;
    this.character.shadowMesh.visible = !on;
    document.getElementById('ph-hide')?.classList.toggle('on', on);
  }

  /** photo mode's time of day (back to what it was when you leave) */
  setPhotoHour(h: number): void {
    this.time.mode = 'manual';
    this.time.manualHour = h;
  }

  setPhotoFov(f: number): void {
    this.camera.fov = Math.max(15, Math.min(90, f));
    this.camera.updateProjectionMatrix();
  }

  /** Take the picture: saved as a PNG straight from the next frame. */
  snap(): void {
    if (!this.photo) return;
    this.shotPending = true;
    this.sound.shutter();
    const fl = document.getElementById('photo-flash')!;
    fl.classList.remove('go');
    void fl.offsetWidth;
    fl.classList.add('go');
  }

  private savePhoto(): void {
    const canvas = this.pipeline.renderer.domElement;
    const d = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const name = `penn-simulator-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}.png`;
    canvas.toBlob((blob) => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
    }, 'image/png');
  }

  /** Fly the photo camera: W / S along where you look, A / D sideways, Q / E down / up, Shift faster. */
  private photoStep(dt: number): void {
    const s = this.input.state;
    const [lx, ly] = this.input.consumeLook();
    const k = this.camera.fov / 62; // slower turning zoomed in
    this.photoYaw -= lx * 0.0042 * k;
    this.photoPitch = Math.max(-1.5, Math.min(1.5, this.photoPitch - ly * 0.0035 * k));
    if (s.zoom) {
      this.setPhotoFov(this.camera.fov * Math.pow(1.1, s.zoom));
      (document.getElementById('ph-fov') as HTMLInputElement).value = String(this.camera.fov);
      s.zoom = 0;
    }
    if (s.jump) {
      s.jump = false;
      this.setPhotoFreeze(!this.photoFreeze);
    }
    s.bike = false;
    const cp = Math.cos(this.photoPitch);
    const fw = new THREE.Vector3(-Math.sin(this.photoYaw) * cp, Math.sin(this.photoPitch), -Math.cos(this.photoYaw) * cp);
    const rt = new THREE.Vector3(Math.cos(this.photoYaw), 0, -Math.sin(this.photoYaw));
    const v = s.sprint ? 22 : 6;
    this.photoPos.addScaledVector(fw, s.moveY * v * dt).addScaledVector(rt, s.moveX * v * dt);
    this.photoPos.y += this.input.rise * v * dt;
    // stay within 150 m of where you're standing (that's where the world is loaded and alive)
    const c = this.controller.position;
    const dx = this.photoPos.x - c.x;
    const dz = this.photoPos.z - c.z;
    const d = Math.hypot(dx, dz);
    if (d > 150) {
      this.photoPos.x = c.x + (dx / d) * 150;
      this.photoPos.z = c.z + (dz / d) * 150;
    }
    const gy = surfaceAt(this.photoPos.x, this.photoPos.z, this.photoPos.y) + 0.25;
    this.photoPos.y = Math.max(gy, Math.min(c.y + 220, this.photoPos.y));
    this.camera.position.copy(this.photoPos);
    this.camera.rotation.set(this.photoPitch, this.photoYaw, 0, 'YXZ');
  }

  toggleMenu(force?: boolean): void {
    const el = document.getElementById('settings')!;
    const open = force ?? el.classList.contains('hidden');
    el.classList.toggle('hidden', !open);
    this.paused = open;
    this.input.enabled = !open;
    this.sound.setActive(!open && !document.hidden);
    if (open && document.pointerLockElement) document.exitPointerLock();
  }

  toggleBigMap(force?: boolean): void {
    const el = document.getElementById('bigmap')!;
    this.bigMapOpen = force ?? el.classList.contains('hidden');
    el.classList.toggle('hidden', !this.bigMapOpen);
    if (this.bigMapOpen) {
      if (document.pointerLockElement) document.exitPointerLock();
      const short = (n: string) => n.replace(/ - .*$/, '').replace(/-Dietrich Library Center/, ' Library').replace(/ College House$/, '');
      const labels = this.manifest.heroes.map((h) => ({ name: short(h.name), x: h.x, z: h.z }));
      this.minimap.openBig(this.controller.position.x, this.controller.position.z, this.compassHeading(), labels);
    }
    this.paused = this.bigMapOpen || !document.getElementById('settings')!.classList.contains('hidden');
    this.input.enabled = !this.paused;
    this.sound.setActive(!this.paused && !document.hidden);
  }

  /** Jump somewhere (from the big map). Stops you, keeps your heading, loads what's around. */
  /** T: get on the nearest scooter (within 1.8 m), or off the one you're on (it's left standing there). */
  private toggleBike(): void {
    const c = this.controller;
    const h = this.character.human;
    if (this.onScooter) {
      this.scooters.put({ x: c.position.x, z: c.position.z, h: c.facing, colour: this.onScooter.colour, y: c.position.y + 0.05 });
      this.onScooter = null;
      this.sound.clunk();
      this.rideScooter.root.visible = false;
      h.setRide(null);
      c.riding = false;
      c.bikeV = 0;
      c.velocity.set(0, 0, 0);
      // step off to the left of it
      c.position.x += Math.cos(c.facing) * 0.55;
      c.position.z -= Math.sin(c.facing) * 0.55;
      return;
    }
    if (!c.onGround || c.flying) return;
    const i = this.scooters.nearest(c.position.x, c.position.z, 1.8);
    if (i < 0) return;
    const b = this.scooters.take(i);
    this.onScooter = b;
    this.sound.clunk();
    this.rideScooter.setColour(b.colour);
    this.rideScooter.root.visible = true;
    c.riding = true;
    c.bikeV = 0;
    c.velocity.set(0, 0, 0);
    c.facing = b.h;
    c.position.set(b.x, Math.max(c.position.y, surfaceAt(b.x, b.z, c.position.y + 0.05)), b.z);
    this.lastFacing = b.h;
    this.rideLean = 0;
    h.setRide(this.rideT);
  }

  /** Y: take off to 25 m above the ground (clear of the trees), or stop flying and drop. */
  private flyPitch = 0;
  private toggleFly(): void {
    const c = this.controller;
    if (this.onScooter || this.photo) return;
    c.flying = !c.flying;
    if (c.flying) {
      c.flyHeight = 25;
      c.onGround = false;
      this.character.human.setFly(true);
    } else this.character.human.setFly(false, c.position.y - surfaceAt(c.position.x, c.position.z, c.position.y + 0.05));
    document.getElementById('btn-fly')?.classList.toggle('on', c.flying);
    this.sound.clunk();
  }

  /** R: rain on / off (just on your screen) */
  toggleRain(): void {
    const on = this.weather.toggle();
    document.getElementById('btn-rain')?.classList.toggle('on', on);
  }

  private promptShown = '';
  /** "Press T to ride" near a scooter; the touch button says what it'll do. */
  private bikePrompt(): void {
    const c = this.controller;
    const near = !this.onScooter && c.onGround && this.scooters.nearest(c.position.x, c.position.z, 1.8) >= 0;
    const touch = this.input.isTouch;
    const fly = c.flying;
    const text = this.onScooter ? (touch ? '' : 'T to get off') : fly ? (touch ? '' : 'Space / Q up and down, Y to drop') : near ? (touch ? '' : 'Press T to ride') : '';
    const key = `${text}|${!!this.onScooter}|${near}|${fly}`;
    if (key === this.promptShown) return;
    this.promptShown = key;
    const el = document.getElementById('prompt')!;
    el.textContent = text;
    el.classList.toggle('hidden', !text);
    el.classList.toggle('quiet', !!this.onScooter || fly);
    const btn = document.getElementById('btn-bike')!;
    btn.classList.toggle('hidden', !(touch && (near || this.onScooter)));
    btn.textContent = this.onScooter ? 'Off' : 'Ride';
  }

  teleportTo(x: number, z: number): void {
    this.controller.teleport(x, surfaceAt(x, z) + 0.05, z);
    this.controller.velocity.set(0, 0, 0);
    this.chunks.update(x, z);
    this.follow.update(0.016, this.controller.position);
    this.toggleBigMap(false);
  }

  private compassHeading(): number {
    // camera forward (-sin yaw, -cos yaw) -> compass radians
    return Math.atan2(-Math.sin(this.follow.yaw), Math.cos(this.follow.yaw));
  }

  private loop = (): void => {
    requestAnimationFrame(this.loop);
    this.timer.update();
    const dt = Math.min(0.05, this.timer.getDelta());
    U.uTime.value += dt;
    this.time.overcast = this.weather.sky;
    this.time.update();

    if (this.debugTop && this.topCam) {
      U.uFogNear.value = 1e6;
      U.uFogFar.value = 2e6;
      this.pipeline.render(this.scene, this.topCam);
      return;
    }

    const frozen = this.photo && this.photoFreeze;
    if (frozen) U.uTime.value -= dt; // (leaves, flags and water hold still too)
    if (!this.paused && this.photo) {
      this.input.poll();
      this.photoStep(dt);
    } else if (!this.paused) {
      this.input.poll();
      const [lx, ly] = this.input.consumeLook();
      this.follow.look(lx, ly);
      if (lx || ly) this.lookHold = 1.5;
      this.lookHold = Math.max(0, this.lookHold - dt);
      if (this.input.state.bike) {
        this.input.state.bike = false;
        this.toggleBike();
      }
      if (this.input.state.zoom) {
        this.follow.zoom(this.input.state.zoom);
        this.input.state.zoom = 0;
      }
      const s = this.input.state;
      this.follow.forward(this.tmpF);
      this.tmpR.set(-this.tmpF.z, 0, this.tmpF.x);
      this.tmpDir.set(0, 0, 0).addScaledVector(this.tmpF, s.moveY).addScaledVector(this.tmpR, s.moveX);
      const amount = Math.min(1, this.tmpDir.length());
      if (amount > 0.001) this.tmpDir.normalize();
      this.controller.flyRise = this.input.flyRise;
      this.controller.update(dt, { dir: this.tmpDir, amount, sprint: s.sprint, jump: s.jump, fwd: s.moveY, side: s.moveX });
      // riding, the camera swings round behind you (unless you're looking about)
      if (this.onScooter && this.lookHold <= 0 && Math.abs(this.controller.bikeV) > 1) {
        let d = this.controller.facing + Math.PI - this.follow.yaw;
        d = Math.atan2(Math.sin(d), Math.cos(d));
        this.follow.yaw += d * (1 - Math.exp(-2.2 * dt));
      }
      s.jump = false;
    }

    const c = this.controller;
    this.character.root.position.copy(c.position);
    if (this.onScooter) {
      // lean into turns (tan(lean) = v * turn rate / g)
      let yr = c.facing - this.lastFacing;
      yr = Math.atan2(Math.sin(yr), Math.cos(yr)) / Math.max(dt, 1e-3);
      const want = Math.max(-0.45, Math.min(0.45, -Math.atan((c.bikeV * yr) / 9.81)));
      this.rideLean += (want - this.rideLean) * Math.min(1, dt * 6);
      this.character.root.rotation.set(0, c.facing, this.rideLean, 'XYZ');
      this.rideScooter.update(dt, c.bikeV, c.steer);
      this.rideScooter.feet(this.rideT.feet);
      this.rideScooter.grips(this.rideT.grips);
      // lean into the wind a bit more at speed
      this.rideT.lean = 0.12 + Math.min(0.12, Math.max(0, c.bikeV - 4) * 0.015);
    } else if (c.flying || this.flyPitch > 0.01) {
      // flying: tip forward as you pick up speed (to ~75 degrees at full tilt), pivoting at the hips
      const want = c.flying ? 0.12 + Math.min(1, c.speed / c.flySpeed) * 1.18 : 0;
      this.flyPitch += (want - this.flyPitch) * (1 - Math.exp(-dt * 3));
      const p = this.flyPitch;
      this.character.root.rotation.set(p, c.facing, 0, 'YXZ');
      this.character.root.position.x -= Math.sin(c.facing) * Math.sin(p) * 1.0;
      this.character.root.position.y += (1 - Math.cos(p)) * 1.0;
      this.character.root.position.z -= Math.cos(c.facing) * Math.sin(p) * 1.0;
    } else this.character.root.rotation.set(0, c.facing, 0, 'XYZ');
    this.lastFacing = c.facing;
    const groundY = c.onGround ? c.position.y : this.collision.groundBelow(c.position.x, c.position.y + 0.2, c.position.z);
    this.character.animate(frozen ? 0 : dt, this.photo ? 0 : c.speed, c.onGround && !c.flying, c.velocity.y, groundY);
    this.follow.fly += ((c.flying ? 1 : 0) - this.follow.fly) * (1 - Math.exp(-dt * 2));
    if (!this.photo) this.follow.update(dt, c.position);
    const far = U.uFogFar.value + 60;
    if (Math.abs(this.camera.far - far) > 5) {
      this.camera.far = far;
      this.camera.updateProjectionMatrix();
    }
    this.chunks.update(c.position.x, c.position.z);
    this.grass.update(c.position.x, c.position.z, this.chunks.stats.loaded);
    if (!this.paused && !frozen) {
      // what the camera can see (in its view, within ~170 m); things only appear and vanish outside it
      this.camera.updateMatrixWorld();
      this.viewM.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse);
      this.frustum.setFromProjectionMatrix(this.viewM);
      const visible = (x: number, z: number, far = 170): boolean => {
        const d = Math.hypot(x - this.camera.position.x, z - this.camera.position.z);
        if (d > far) return false;
        this.viewS.center.set(x, surfaceAt(x, z) + 1, z);
        this.viewS.radius = 3;
        return this.frustum.intersectsSphere(this.viewS);
      };
      // could you see someone standing there? (in view, and not behind a building)
      const seen = (x: number, z: number): boolean => {
        if (!visible(x, z)) return false;
        const cp = this.camera.position;
        this.seeTo.set(x - cp.x, surfaceAt(x, z, heightAt(x, z)) + 1.2 - cp.y, z - cp.z);
        const L = this.seeTo.length();
        return this.collision.raycast(cp, this.seeTo.normalize(), L) >= L - 1.5;
      };
      this.people.update(dt, c.position, (x, z) => this.traffic.canCross(x, z), (x, z) => groundTypeAt(x, z) === GROUND.road, seen);
      this.traffic.update(dt, c.position, this.people.spots, (x, z) => visible(x, z, 330));
      this.leaves.update(dt, c.position.x, c.position.z, this.chunks);
    }
    // rain: the levels, the drops and splashes round the camera; umbrellas up (yours too, unless
    // you're on a scooter or flying)
    this.weather.update(frozen ? 0 : dt, this.camera.position, (x, z) => {
      const up = onDeck(x, z);
      const g = groundTypeAt(x, z);
      if (!up && g !== GROUND.road && g !== GROUND.sidewalk && g !== GROUND.path && g !== GROUND.brick && g !== GROUND.parking && g !== GROUND.setts) return null;
      return surfaceAt(x, z);
    });
    this.people.rain = this.weather.raining;
    this.character.human.setUmbrella(this.weather.raining && !this.onScooter && !c.flying ? UMBRELLA_PENN : null);
    this.traffic.render(c.position.x, c.position.z, this.chunks);
    this.scooters.update(c.position.x, c.position.z);
    this.bikePrompt();

    for (const f of this.frameHooks) f(dt);
    this.minimap.draw(c.position.x, c.position.z, this.compassHeading());
    this.updateLabels(dt);
    this.updateStats(dt);
    this.pipeline.renderer.info.reset();
    this.shadows.update(this.pipeline.renderer, this.scene, c.position.x, c.position.y, c.position.z, this.time.elev > -1);
    this.pipeline.render(this.scene, this.camera);
    if (this.shotPending) {
      this.shotPending = false;
      this.savePhoto();
    }
    this.updateSound(dt);
  };

  private updateSound(dt: number): void {
    if (!this.sound.running) return;
    const c = this.controller;
    // how far the nearest street is, looked up twice a second
    if ((this.streetT -= dt) <= 0) {
      this.streetT = 0.5;
      let best = 100;
      for (const r of [4, 10, 20, 35, 55, 80])
        for (let a = 0; a < 8 && best > r; a++) {
          const ang = (a / 8) * Math.PI * 2;
          if (groundTypeAt(c.position.x + Math.cos(ang) * r, c.position.z + Math.sin(ang) * r) === GROUND.road) best = r;
        }
      this.streetDist = best;
    }
    const up = onDeck(c.position.x, c.position.z) && c.position.y > groundAt(c.position.x, c.position.z) + 1;
    const frozen = this.photo && this.photoFreeze;
    this.sound.update({
      dt,
      listener: this.camera,
      speed: this.photo ? 0 : c.speed,
      onGround: c.onGround,
      vy: c.velocity.y,
      riding: !!this.onScooter && !this.photo,
      scooterV: c.bikeV,
      throttle: this.onScooter ? this.input.state.moveY : 0,
      surface: surfaceOf(groundTypeAt(c.position.x, c.position.z), up),
      cars: frozen ? [] : this.traffic.carsForSound(),
      crowd: frozen ? 0 : this.people.countNear(this.camera.position.x, this.camera.position.z, 18),
      streetDist: this.streetDist,
      day: Math.max(0, Math.min(1, (this.time.elev + 4) / 10)),
      rain: this.weather.rain,
      umbrella: this.weather.raining && !this.onScooter && !c.flying,
    });
  }

  private updateLabels(dt: number): void {
    this.labelTimer -= dt;
    if (this.labelTimer > 0) return;
    this.labelTimer = 0.4;
    const p = this.controller.position;
    let best = '';
    let bestD = Infinity;
    for (const n of this.chunks.named) {
      const dx = Math.max(n.minX - p.x, 0, p.x - n.maxX);
      const dz = Math.max(n.minZ - p.z, 0, p.z - n.maxZ);
      const d = Math.hypot(dx, dz);
      if (d < 14 && d < bestD) {
        bestD = d;
        best = n.name;
      }
    }
    const el = document.getElementById('place-label')!;
    if (best !== this.currentLabel) {
      this.currentLabel = best;
      if (best) el.textContent = best;
      el.classList.toggle('show', !!best);
    }
    const placard = document.getElementById('placard')!;
    const near = this.placements.find((q) => q.label && Math.hypot(q.x - p.x, q.z - p.z) < 7);
    placard.classList.toggle('hidden', !near);
    if (near) placard.textContent = near.label!;
  }

  private updateStats(dt: number): void {
    const f = this.fpsAcc;
    f.t += dt;
    f.n++;
    if (f.t < 0.5) return;
    f.fps = f.n / f.t;
    f.t = 0;
    f.n = 0;
    const el = document.getElementById('stats')!;
    const show = this.settings.showFps || params.get('fps') === '1';
    el.classList.toggle('hidden', !show);
    if (!show) return;
    const info = this.pipeline.renderer.info;
    const st = this.chunks.stats;
    const p = this.controller.position;
    const [rw, rh] = this.pipeline.internalSize;
    el.textContent = `${f.fps.toFixed(0)} fps  ${rw}x${rh}\ncalls ${info.render.calls}  tris ${(info.render.triangles / 1000).toFixed(0)}k\nchunks ${st.loaded}/${st.total} (+${st.pending})\npos ${p.x.toFixed(0)}, ${p.z.toFixed(0)}  heroes ${Object.keys(HERO_BUILDERS).length}`;
  }
}
