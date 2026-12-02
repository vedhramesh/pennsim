// Unified input: keyboard + mouse (pointer lock or drag) on desktop, joystick + drag on touch.
export interface InputState {
  moveX: number; // -1..1 (strafe right +)
  moveY: number; // -1..1 (forward +)
  sprint: boolean;
  /** T (or the Ride button): get on or off a scooter; edge-triggered, consumed by the game */
  bike: boolean;
  jump: boolean; // edge-triggered, consumed by the controller
  lookDX: number; // accumulated pixels since last frame
  lookDY: number;
  zoom: number; // accumulated wheel delta
}

export class Input {
  readonly state: InputState = { moveX: 0, moveY: 0, sprint: false, bike: false, jump: false, lookDX: 0, lookDY: 0, zoom: 0 };
  readonly isTouch: boolean;
  enabled = true;
  /** photo mode: Space freezes time instead of jumping, Q / E fly down / up */
  photo = false;
  /** photo mode up / down (-1..1) */
  rise = 0;
  /** flying up / down (-1..1): Space or E up, Q down */
  flyRise = 0;
  sensitivity = 1;
  invertY = false;
  onMenu: (() => void) | null = null;
  onMap: (() => void) | null = null;
  onFilter: (() => void) | null = null;
  onPhoto: (() => void) | null = null;
  onShutter: (() => void) | null = null;
  onHide: (() => void) | null = null;
  onFly: (() => void) | null = null;
  onRain: (() => void) | null = null;

  private keys = new Set<string>();
  /** touch: the jump button held down (climbs while flying) */
  private jumpHeld = false;
  private joyId: number | null = null;
  private joyOrigin = { x: 0, y: 0 };
  private joyVec = { x: 0, y: 0 };
  private lookId: number | null = null;
  private lookLast = { x: 0, y: 0 };
  private mouseDrag = false;
  private canvas: HTMLCanvasElement;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.isTouch = matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window;
    window.addEventListener('keydown', (e) => this.onKey(e, true));
    window.addEventListener('keyup', (e) => this.onKey(e, false));
    window.addEventListener('blur', () => this.keys.clear());
    canvas.addEventListener('wheel', (e) => {
      this.state.zoom += Math.sign(e.deltaY);
      e.preventDefault();
    }, { passive: false });
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());

    if (this.isTouch) this.setupTouch();
    else this.setupMouse();
  }

  /** Let go of every key (e.g. when the chat box takes the keyboard). */
  clearKeys(): void {
    this.keys.clear();
  }

  /** The chat box is open: every key is for it (none open the map or menu behind it). */
  typing = false;

  private onKey(e: KeyboardEvent, down: boolean) {
    // typing in a box (chat): the keys are for the box; a key let go still counts as let go
    const tg = e.target as HTMLElement | null;
    if (this.typing || (tg && (tg.tagName === 'INPUT' || tg.tagName === 'TEXTAREA') && (tg as HTMLInputElement).type !== 'checkbox' && (tg as HTMLInputElement).type !== 'range')) {
      if (!down) this.keys.delete(e.code);
      return;
    }
    if (!this.enabled && e.code !== 'Escape' && e.code !== 'KeyM') return;
    if (e.code === 'Space' && this.photo) e.preventDefault();
    const k = e.code;
    if (down && !e.repeat) {
      if (k === 'Space') this.state.jump = true;
      if (k === 'KeyT') this.state.bike = true;
      if (k === 'Escape') this.onMenu?.();
      if (k === 'KeyP') this.onPhoto?.();
      if (k === 'Enter' || k === 'KeyC') this.onShutter?.();
      if (k === 'KeyH') this.onHide?.();
      if (k === 'KeyM') this.onMap?.();
      if (k === 'KeyF') this.onFilter?.();
      if (k === 'KeyY') this.onFly?.();
      if (k === 'KeyR') this.onRain?.();
    }
    if (down) this.keys.add(k);
    else this.keys.delete(k);
    if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(k)) e.preventDefault();
  }

  private setupMouse() {
    this.canvas.addEventListener('mousedown', (e) => {
      if (!this.enabled) return;
      if (document.pointerLockElement !== this.canvas && this.canvas.requestPointerLock) {
        try {
          const r = this.canvas.requestPointerLock() as unknown as Promise<void> | undefined;
          r?.catch?.(() => (this.mouseDrag = true));
        } catch {
          this.mouseDrag = true;
        }
      }
      if (e.button === 0 || e.button === 2) this.mouseDrag = true;
    });
    window.addEventListener('mouseup', () => (this.mouseDrag = false));
    window.addEventListener('mousemove', (e) => {
      if (!this.enabled) return;
      if (document.pointerLockElement === this.canvas || this.mouseDrag) {
        this.state.lookDX += e.movementX;
        this.state.lookDY += e.movementY;
      }
    });
  }

  private setupTouch() {
    const base = document.getElementById('joy-base')!;
    const knob = document.getElementById('joy-knob')!;
    const jump = document.getElementById('btn-jump')!;
    document.getElementById('touch')!.classList.remove('hidden');
    const R = 56;

    jump.addEventListener('touchstart', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.state.jump = true;
      this.jumpHeld = true;
    }, { passive: false });
    const let_go = () => (this.jumpHeld = false);
    jump.addEventListener('touchend', let_go);
    jump.addEventListener('touchcancel', let_go);
    document.getElementById('btn-bike')!.addEventListener('touchstart', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.state.bike = true;
    }, { passive: false });
    document.getElementById('btn-fly')!.addEventListener('touchstart', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.onFly?.();
    }, { passive: false });
    document.getElementById('btn-rain')?.addEventListener('touchstart', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.onRain?.();
    }, { passive: false });

    const start = (e: TouchEvent) => {
      if (!this.enabled) return;
      for (const t of Array.from(e.changedTouches)) {
        if (t.clientX < window.innerWidth * 0.45 && this.joyId === null) {
          this.joyId = t.identifier;
          this.joyOrigin = { x: t.clientX, y: t.clientY };
          base.style.left = `${t.clientX - 60}px`;
          base.style.top = `${t.clientY - 60}px`;
          base.style.bottom = 'auto';
          base.style.opacity = '0.9';
        } else if (this.lookId === null) {
          this.lookId = t.identifier;
          this.lookLast = { x: t.clientX, y: t.clientY };
        }
      }
      e.preventDefault();
    };
    const move = (e: TouchEvent) => {
      for (const t of Array.from(e.changedTouches)) {
        if (t.identifier === this.joyId) {
          let dx = t.clientX - this.joyOrigin.x;
          let dy = t.clientY - this.joyOrigin.y;
          const l = Math.hypot(dx, dy);
          if (l > R) {
            dx = (dx / l) * R;
            dy = (dy / l) * R;
          }
          knob.style.transform = `translate(${dx}px, ${dy}px)`;
          this.joyVec = { x: dx / R, y: -dy / R };
        } else if (t.identifier === this.lookId) {
          this.state.lookDX += (t.clientX - this.lookLast.x) * 1.6;
          this.state.lookDY += (t.clientY - this.lookLast.y) * 1.6;
          this.lookLast = { x: t.clientX, y: t.clientY };
        }
      }
      e.preventDefault();
    };
    const end = (e: TouchEvent) => {
      for (const t of Array.from(e.changedTouches)) {
        if (t.identifier === this.joyId) {
          this.joyId = null;
          this.joyVec = { x: 0, y: 0 };
          knob.style.transform = '';
          base.style.left = '';
          base.style.top = '';
          base.style.bottom = '';
          base.style.opacity = '';
        } else if (t.identifier === this.lookId) this.lookId = null;
      }
    };
    this.canvas.addEventListener('touchstart', start, { passive: false });
    this.canvas.addEventListener('touchmove', move, { passive: false });
    this.canvas.addEventListener('touchend', end);
    this.canvas.addEventListener('touchcancel', end);
  }

  /** Call once per frame before reading state. */
  poll(): void {
    const k = this.keys;
    let x = 0;
    let y = 0;
    if (k.has('KeyW') || k.has('ArrowUp')) y += 1;
    if (k.has('KeyS') || k.has('ArrowDown')) y -= 1;
    if (k.has('KeyD') || k.has('ArrowRight')) x += 1;
    if (k.has('KeyA') || k.has('ArrowLeft')) x -= 1;
    let sprint = k.has('ShiftLeft') || k.has('ShiftRight');
    if (this.joyId !== null) {
      x = this.joyVec.x;
      y = this.joyVec.y;
      sprint = Math.hypot(x, y) > 0.92;
    }
    const l = Math.hypot(x, y);
    if (l > 1) {
      x /= l;
      y /= l;
    }
    this.state.moveX = this.enabled ? x : 0;
    this.state.moveY = this.enabled ? y : 0;
    this.state.sprint = this.enabled && sprint;
    this.rise = this.enabled ? (k.has('KeyE') ? 1 : 0) - (k.has('KeyQ') ? 1 : 0) : 0;
    this.flyRise = this.enabled ? (k.has('KeyE') || k.has('Space') || this.jumpHeld ? 1 : 0) - (k.has('KeyQ') ? 1 : 0) : 0;
  }

  consumeLook(): [number, number] {
    const s = this.sensitivity;
    const out: [number, number] = [this.state.lookDX * s, this.state.lookDY * s * (this.invertY ? -1 : 1)];
    this.state.lookDX = 0;
    this.state.lookDY = 0;
    return out;
  }
}
