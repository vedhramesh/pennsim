// Minimap: the whole world pre-rendered once to an offscreen canvas, then cropped around the player.
import { GROUND, type Manifest } from '../../shared/format';
import { fetchBundle } from '../world/loader';

const GROUND_COL: Record<number, string> = {
  [GROUND.grass]: '#5f8a3c',
  [GROUND.water]: '#2f5f73',
  [GROUND.road]: '#3b3b40',
  [GROUND.sidewalk]: '#9c968a',
  [GROUND.path]: '#b3a990',
  [GROUND.brick]: '#a9573f',
  [GROUND.mulch]: '#5a3e2b',
  [GROUND.setts]: '#8c8a85',
  [GROUND.pit]: '#3b2e25',
  [GROUND.parking]: '#4b4b50',
  [GROUND.pitch]: '#4f8f36',
  [GROUND.rail]: '#5a4c40',
};

export class Minimap {
  private world: HTMLCanvasElement | null = null;
  private ppm = 1; // pixels per meter in the prerender
  private minX = 0;
  private minZ = 0;
  private ctx: CanvasRenderingContext2D;
  private bigCtx: CanvasRenderingContext2D;
  zoom = 0.75; // minimap px per meter
  /** building rings (world xz), for keeping teleports out of buildings */
  private bRings: Float32Array[] = [];
  private bBox: [number, number, number, number][] = [];
  private bGrid = new Map<string, number[]>();
  // big map view: world (x, z) -> canvas px = (x - vx) * vs + W/2 ...
  private vx = 0;
  private vz = 0;
  private vs = 1;
  private player = { x: 0, z: 0, heading: 0 };
  private marker: { x: number; z: number } | null = null;
  private labels: { name: string; x: number; z: number }[] = [];
  private bad = false;
  /** called with a world point when the marker is dropped somewhere you can stand */
  onTeleport: ((x: number, z: number) => void) | null = null;

  constructor(private canvas: HTMLCanvasElement, private big: HTMLCanvasElement, private manifest: Manifest) {
    this.ctx = canvas.getContext('2d')!;
    this.bigCtx = big.getContext('2d')!;
  }

  async load(): Promise<void> {
    const b = await fetchBundle<{ scale: number }>(this.manifest.minimap.url);
    const a = b.arrays as Record<string, any>;
    const s = b.meta.scale;
    const { minX, maxX, minZ, maxZ } = this.manifest.bounds;
    this.minX = minX;
    this.minZ = minZ;
    const W = maxX - minX;
    const H = maxZ - minZ;
    this.ppm = Math.min(1.25, 2600 / Math.max(W, H));
    const c = document.createElement('canvas');
    c.width = Math.ceil(W * this.ppm);
    c.height = Math.ceil(H * this.ppm);
    const g = c.getContext('2d')!;
    g.fillStyle = '#6d7448';
    g.fillRect(0, 0, c.width, c.height);
    const px = (v: number) => (v * s - minX) * this.ppm;
    const pz = (v: number) => (v * s - minZ) * this.ppm;

    // ground polygons (even-odd for holes)
    const polyRing: Uint32Array = a.g_polyRing;
    const ringStart: Uint32Array = a.g_ringStart;
    const gxz: Int16Array = a.g_xz;
    const gType: Uint8Array = a.g_type;
    const order = [GROUND.grass, GROUND.mulch, GROUND.pitch, GROUND.parking, GROUND.sidewalk, GROUND.setts, GROUND.pit, GROUND.path, GROUND.brick, GROUND.rail, GROUND.road, GROUND.water];
    for (const layer of order) {
      g.fillStyle = GROUND_COL[layer] ?? '#777';
      g.beginPath();
      for (let p = 0; p < gType.length; p++) {
        if (gType[p] !== layer) continue;
        for (let r = polyRing[p]!; r < polyRing[p + 1]!; r++) {
          for (let v = ringStart[r]!; v < ringStart[r + 1]!; v++) {
            const x = px(gxz[v * 2]!);
            const z = pz(gxz[v * 2 + 1]!);
            if (v === ringStart[r]) g.moveTo(x, z);
            else g.lineTo(x, z);
          }
          g.closePath();
        }
      }
      g.fill('evenodd');
    }
    // buildings
    const bStart: Uint32Array = a.b_ringStart;
    const bxz: Int16Array = a.b_xz;
    const bKind: Uint8Array = a.b_kind;
    for (let r = 0; r < bKind.length; r++) {
      const n = bStart[r + 1]! - bStart[r]!;
      const ring = new Float32Array(n * 2);
      let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
      for (let v = 0; v < n; v++) {
        const x = bxz[(bStart[r]! + v) * 2]! * s;
        const z = bxz[(bStart[r]! + v) * 2 + 1]! * s;
        ring[v * 2] = x;
        ring[v * 2 + 1] = z;
        x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z);
      }
      this.bRings.push(ring);
      this.bBox.push([x0, z0, x1, z1]);
      for (let gx = Math.floor(x0 / 50); gx <= Math.floor(x1 / 50); gx++)
        for (let gz = Math.floor(z0 / 50); gz <= Math.floor(z1 / 50); gz++) {
          const key = `${gx},${gz}`;
          if (!this.bGrid.has(key)) this.bGrid.set(key, []);
          this.bGrid.get(key)!.push(r);
        }
    }
    for (const kind of [1, 0, 2]) {
      g.fillStyle = kind === 2 ? '#e8b26a' : kind === 1 ? '#8d8378' : '#c9b9a2';
      g.strokeStyle = 'rgba(30,20,15,0.6)';
      g.lineWidth = 1;
      g.beginPath();
      for (let r = 0; r < bKind.length; r++) {
        if (bKind[r] !== kind) continue;
        for (let v = bStart[r]!; v < bStart[r + 1]!; v++) {
          const x = px(bxz[v * 2]!);
          const z = pz(bxz[v * 2 + 1]!);
          if (v === bStart[r]) g.moveTo(x, z);
          else g.lineTo(x, z);
        }
        g.closePath();
      }
      g.fill();
      g.stroke();
    }
    // playable edge
    g.strokeStyle = 'rgba(255,190,90,0.9)';
    g.lineWidth = 2;
    g.setLineDash([6, 4]);
    for (const ring of this.manifest.playable) {
      g.beginPath();
      ring.forEach(([x, z], i) => (i ? g.lineTo((x - minX) * this.ppm, (z - minZ) * this.ppm) : g.moveTo((x - minX) * this.ppm, (z - minZ) * this.ppm)));
      g.closePath();
      g.stroke();
    }
    this.world = c;
  }

  private drawArrow(g: CanvasRenderingContext2D, x: number, y: number, heading: number, size: number) {
    g.save();
    g.translate(x, y);
    g.rotate(heading);
    g.fillStyle = '#ff4b3a';
    g.strokeStyle = '#fff';
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(0, -size);
    g.lineTo(size * 0.7, size * 0.8);
    g.lineTo(0, size * 0.35);
    g.lineTo(-size * 0.7, size * 0.8);
    g.closePath();
    g.fill();
    g.stroke();
    g.restore();
  }

  /**
   * Other players in your room (multiplayer): a blue dot each, on the minimap and the big map
   * (with their names on the big map when there's room). It's what the game already knows to draw
   * their bodies, so it costs the server nothing.
   */
  others: (() => { x: number; z: number; name: string }[]) | null = null;
  private bigT = 0;

  private dot(g: CanvasRenderingContext2D, x: number, y: number, r: number): void {
    g.fillStyle = '#3d8bff';
    g.strokeStyle = '#fff';
    g.lineWidth = Math.max(1, r * 0.45);
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    g.fill();
    g.stroke();
  }

  /** heading: compass radians (0 = north, clockwise) */
  draw(x: number, z: number, heading: number): void {
    const cv = this.canvas;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const W = Math.round(cv.clientWidth * dpr);
    if (cv.width !== W) {
      cv.width = W;
      cv.height = W;
    }
    const g = this.ctx;
    g.fillStyle = '#2b3a22';
    g.fillRect(0, 0, W, W);
    if (!this.world) return;
    const scale = (this.zoom * dpr) / this.ppm;
    const sx = (x - this.minX) * this.ppm;
    const sz = (z - this.minZ) * this.ppm;
    g.save();
    g.translate(W / 2, W / 2);
    g.scale(scale, scale);
    g.drawImage(this.world, -sx, -sz);
    g.restore();
    const others = this.others?.() ?? [];
    const k = this.zoom * dpr;
    for (const o of others) {
      const ox = W / 2 + (o.x - x) * k;
      const oy = W / 2 + (o.z - z) * k;
      if (Math.hypot(ox - W / 2, oy - W / 2) < W / 2 - 5 * dpr) this.dot(g, ox, oy, 3.5 * dpr);
    }
    // the big map, while it's open, follows them too (4 times a second)
    if (others.length && this.big.offsetParent && performance.now() - this.bigT > 250) {
      this.bigT = performance.now();
      this.renderBig();
    }
    this.drawArrow(g, W / 2, W / 2, heading, 9 * dpr);
    // north tick
    g.fillStyle = '#fff';
    g.font = `bold ${11 * dpr}px sans-serif`;
    g.textAlign = 'center';
    g.fillText('N', W / 2, 13 * dpr);
  }

  /** Open the big map centred on the player. */
  openBig(x: number, z: number, heading: number, labels: { name: string; x: number; z: number }[]): void {
    this.player = { x, z, heading };
    this.labels = labels;
    this.marker = null;
    this.bad = false;
    const cv = this.big;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    cv.width = Math.round(cv.clientWidth * dpr);
    cv.height = Math.round(cv.clientHeight * dpr);
    // start at ~700 m across, centred on you
    this.vs = Math.max(this.fitScale(), cv.width / 700);
    this.vx = x;
    this.vz = z;
    this.clampView();
    this.renderBig();
  }

  private fitScale(): number {
    const { minX, maxX, minZ, maxZ } = this.manifest.bounds;
    return Math.min(this.big.width / (maxX - minX), this.big.height / (maxZ - minZ));
  }

  private clampView(): void {
    const { minX, maxX, minZ, maxZ } = this.manifest.bounds;
    this.vs = Math.min(Math.max(this.vs, this.fitScale()), 6 * Math.min(window.devicePixelRatio || 1, 2));
    const hw = this.big.width / 2 / this.vs;
    const hh = this.big.height / 2 / this.vs;
    this.vx = maxX - minX <= hw * 2 ? (minX + maxX) / 2 : Math.min(maxX - hw, Math.max(minX + hw, this.vx));
    this.vz = maxZ - minZ <= hh * 2 ? (minZ + maxZ) / 2 : Math.min(maxZ - hh, Math.max(minZ + hh, this.vz));
  }

  private toCanvas(x: number, z: number): [number, number] {
    return [(x - this.vx) * this.vs + this.big.width / 2, (z - this.vz) * this.vs + this.big.height / 2];
  }

  private toWorld(cx: number, cy: number): [number, number] {
    return [(cx - this.big.width / 2) / this.vs + this.vx, (cy - this.big.height / 2) / this.vs + this.vz];
  }

  /** Can you stand here? Inside the playable area and not inside a building. */
  canStand(x: number, z: number): boolean {
    if (!this.manifest.playable.some((r) => pointInXZ(x, z, r))) return false;
    for (const i of this.bGrid.get(`${Math.floor(x / 50)},${Math.floor(z / 50)}`) ?? []) {
      const b = this.bBox[i]!;
      if (x < b[0] - 0.6 || x > b[2] + 0.6 || z < b[1] - 0.6 || z > b[3] + 0.6) continue;
      if (pointInFlat(x, z, this.bRings[i]!)) return false;
    }
    return true;
  }

  /** Nearest spot within ~40 m where you can stand, or null. */
  private standNear(x: number, z: number): [number, number] | null {
    // a little elbow room so you don't land with your nose (and the camera) in a wall
    const roomy = (px: number, pz: number) => this.canStand(px, pz) && [0, 1, 2, 3, 4, 5].every((k) => this.canStand(px + Math.cos(k * 1.047) * 1.5, pz + Math.sin(k * 1.047) * 1.5));
    if (roomy(x, z)) return [x, z];
    for (let r = 1; r <= 40; r += 1)
      for (let k = 0; k < 16; k++) {
        const a = (k / 16) * Math.PI * 2;
        const px = x + Math.cos(a) * r;
        const pz = z + Math.sin(a) * r;
        if (roomy(px, pz)) return [px, pz];
      }
    if (this.canStand(x, z)) return [x, z];
    for (let r = 1.5; r <= 40; r += 1.5)
      for (let k = 0; k < 16; k++) {
        const a = (k / 16) * Math.PI * 2;
        const px = x + Math.cos(a) * r;
        const pz = z + Math.sin(a) * r;
        if (this.canStand(px, pz)) return [px, pz];
      }
    return null;
  }

  /** quick test while dragging: somewhere to stand within ~12 m */
  private okNear(x: number, z: number): boolean {
    if (this.canStand(x, z)) return true;
    for (let r = 3; r <= 12; r += 3) for (let k = 0; k < 12; k++) if (this.canStand(x + Math.cos(k * 0.5236) * r, z + Math.sin(k * 0.5236) * r)) return true;
    return false;
  }

  private renderBig(): void {
    const cv = this.big;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const g = this.bigCtx;
    g.fillStyle = '#2b3a22';
    g.fillRect(0, 0, cv.width, cv.height);
    if (!this.world) return;
    const k = this.vs / this.ppm;
    const [ox, oy] = this.toCanvas(this.minX, this.minZ);
    g.imageSmoothingEnabled = true;
    g.drawImage(this.world, ox, oy, this.world.width * k, this.world.height * k);
    g.font = `${11 * dpr}px sans-serif`;
    g.textAlign = 'center';
    const placed: { x0: number; x1: number; y0: number; y1: number }[] = [];
    for (const l of this.labels) {
      const [lx, ly] = this.toCanvas(l.x, l.z);
      if (lx < -50 || ly < -20 || lx > cv.width + 50 || ly > cv.height + 20) continue;
      const w = g.measureText(l.name).width;
      const box = { x0: lx - w / 2 - 3, x1: lx + w / 2 + 3, y0: ly - 12 * dpr, y1: ly + 3 };
      if (placed.some((b) => b.x0 < box.x1 && b.x1 > box.x0 && b.y0 < box.y1 && b.y1 > box.y0)) continue;
      placed.push(box);
      g.fillStyle = 'rgba(0,0,0,0.65)';
      g.fillText(l.name, lx + 1, ly + 1);
      g.fillStyle = '#ffe2b0';
      g.fillText(l.name, lx, ly);
    }
    // other players: dots, and their names when zoomed in enough (or there aren't many)
    const others = this.others?.() ?? [];
    const named = others.length <= 15 || cv.width / this.vs < 450;
    g.font = `bold ${10 * dpr}px sans-serif`;
    for (const o of others) {
      const [ox, oy] = this.toCanvas(o.x, o.z);
      if (ox < -20 || oy < -20 || ox > cv.width + 20 || oy > cv.height + 20) continue;
      this.dot(g, ox, oy, 5 * dpr);
      if (named) {
        g.fillStyle = 'rgba(0,0,0,0.7)';
        g.fillText(o.name, ox + 1, oy - 8 * dpr + 1);
        g.fillStyle = '#cfe2ff';
        g.fillText(o.name, ox, oy - 8 * dpr);
      }
    }
    const [px, py] = this.toCanvas(this.player.x, this.player.z);
    if (this.marker) {
      // ghost of where you are, a line to where you're going
      g.globalAlpha = 0.45;
      this.drawArrow(g, px, py, this.player.heading, 10 * dpr);
      g.globalAlpha = 1;
      const [mx, my] = this.toCanvas(this.marker.x, this.marker.z);
      g.strokeStyle = this.bad ? 'rgba(255,90,70,0.9)' : 'rgba(255,240,200,0.9)';
      g.lineWidth = 2 * dpr;
      g.setLineDash([5 * dpr, 4 * dpr]);
      g.beginPath();
      g.moveTo(px, py);
      g.lineTo(mx, my);
      g.stroke();
      g.setLineDash([]);
      this.drawPin(g, mx, my, dpr, this.bad);
    } else this.drawArrow(g, px, py, this.player.heading, 11 * dpr);
  }

  private drawPin(g: CanvasRenderingContext2D, x: number, y: number, dpr: number, bad: boolean) {
    g.save();
    g.translate(x, y);
    g.fillStyle = bad ? '#7a7a7a' : '#ff4b3a';
    g.strokeStyle = '#fff';
    g.lineWidth = 2 * dpr;
    g.beginPath();
    g.arc(0, -16 * dpr, 8 * dpr, Math.PI * 0.85, Math.PI * 0.15, false);
    g.lineTo(0, 0);
    g.closePath();
    g.fill();
    g.stroke();
    g.fillStyle = '#fff';
    g.beginPath();
    g.arc(0, -16 * dpr, 3 * dpr, 0, Math.PI * 2);
    g.fill();
    g.restore();
  }

  /** Pointer handling for the big map: drag the arrow somewhere to go there; drag elsewhere to pan,
   *  wheel / pinch to zoom. */
  wireBigMap(): void {
    const cv = this.big;
    const pts = new Map<number, { x: number; y: number }>();
    let mode: 'none' | 'marker' | 'pan' = 'none';
    let pinch0 = 0;
    let s0 = 1;
    const local = (e: PointerEvent | WheelEvent) => {
      const r = cv.getBoundingClientRect();
      return { x: ((e.clientX - r.left) / r.width) * cv.width, y: ((e.clientY - r.top) / r.height) * cv.height };
    };
    cv.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      cv.setPointerCapture(e.pointerId);
      const p = local(e);
      pts.set(e.pointerId, p);
      if (pts.size === 2) {
        const [a, b] = [...pts.values()];
        pinch0 = Math.hypot(a!.x - b!.x, a!.y - b!.y);
        s0 = this.vs;
        mode = 'pan';
        this.marker = null;
        this.renderBig();
        return;
      }
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const [px, py] = this.toCanvas(this.player.x, this.player.z);
      if (Math.hypot(p.x - px, p.y - py) < 30 * dpr) {
        mode = 'marker';
        const [wx, wz] = this.toWorld(p.x, p.y - 16 * dpr);
        this.marker = { x: wx, z: wz };
        this.bad = !this.okNear(wx, wz);
      } else mode = 'pan';
      this.renderBig();
    });
    cv.addEventListener('pointermove', (e) => {
      const prev = pts.get(e.pointerId);
      if (!prev) return;
      const p = local(e);
      pts.set(e.pointerId, p);
      if (pts.size === 2) {
        const [a, b] = [...pts.values()];
        const d = Math.hypot(a!.x - b!.x, a!.y - b!.y);
        if (pinch0 > 0) {
          this.vs = (s0 * d) / pinch0;
          this.clampView();
          this.renderBig();
        }
        return;
      }
      if (mode === 'marker') {
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        // the pin's point sits just below your finger so you can see where it lands
        const [wx, wz] = this.toWorld(p.x, p.y - 16 * dpr);
        this.marker = { x: wx, z: wz };
        this.bad = !this.okNear(wx, wz);
      } else if (mode === 'pan') {
        this.vx -= (p.x - prev.x) / this.vs;
        this.vz -= (p.y - prev.y) / this.vs;
        this.clampView();
      }
      this.renderBig();
    });
    const up = (e: PointerEvent) => {
      if (!pts.has(e.pointerId)) return;
      pts.delete(e.pointerId);
      if (mode === 'marker' && this.marker && pts.size === 0) {
        const spot = this.standNear(this.marker.x, this.marker.z);
        if (spot && Math.hypot(spot[0] - this.player.x, spot[1] - this.player.z) > 1) this.onTeleport?.(spot[0], spot[1]);
        this.marker = null;
        this.renderBig();
      }
      if (pts.size === 0) mode = 'none';
    };
    cv.addEventListener('pointerup', up);
    cv.addEventListener('pointercancel', up);
    cv.addEventListener('click', (e) => e.stopPropagation());
    cv.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const p = local(e);
        const [wx, wz] = this.toWorld(p.x, p.y);
        this.vs *= Math.exp(-e.deltaY * 0.0015);
        this.clampView();
        // keep the point under the cursor fixed
        const [nx, nz] = this.toWorld(p.x, p.y);
        this.vx += wx - nx;
        this.vz += wz - nz;
        this.clampView();
        this.renderBig();
      },
      { passive: false },
    );
  }
}

function pointInXZ(x: number, z: number, ring: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i]!;
    const [xj, zj] = ring[j]!;
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

function pointInFlat(x: number, z: number, r: Float32Array): boolean {
  let inside = false;
  const n = r.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = r[i * 2]!, zi = r[i * 2 + 1]!, xj = r[j * 2]!, zj = r[j * 2 + 1]!;
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}
