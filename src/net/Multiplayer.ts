// The game's end of multiplayer (server: server/, protocol: shared/mp.ts). One WebSocket to a
// room on the server; a full room points to the next. If the server can't be reached (not
// deployed yet, offline, or the free plan's daily requests used up) the game carries on alone
// and tries again a few times, then stops until the page is reloaded.
//
// Sending is what the free plan counts, so you only send when the others would otherwise see you
// wrong: the others carry you along at your last speed and direction, so walking or riding in a
// straight line costs nothing; a message goes out when you've drifted 25 cm from where they think
// you are, turned, sped up or stopped, or started / stopped flying, riding or falling (at most
// every 250 ms, those last ones straight away). Standing still costs nothing (a keep-alive ping
// every 25 s is answered by Cloudflare without waking the room).
//
// A tab left in the background for AWAY_MS leaves the room (it can't move or ping in there, so
// to everyone else it'd be a frozen ghost) and rejoins as soon as you come back to it.
import { cleanChat, isBlocked } from '../../shared/chatFilter';
import { AWAY_MS, CHAT_GAP_MS, CHAT_MAX, MAX_ROOMS, SEND_MS, cleanLook, cleanState, type Look, type State } from '../../shared/mp';

export interface Peer {
  id: number;
  name: string;
  look: Look;
  s: State | null;
  /** performance.now() when s arrived */
  t: number;
}

export interface MpEvents {
  hi(me: { id: number; name: string; room: number }): void;
  join(p: Peer): void;
  leave(id: number): void;
  look(id: number, look: Look): void;
  chat(id: number, m: string): void;
  /** the server locked your chat */
  lock(): void;
  slow(): void;
  /** connected / gone */
  status(): void;
}

const LOCK_KEY = 'pennsim.chatLocked';
export const chatLocked = (): boolean => {
  try {
    return localStorage.getItem(LOCK_KEY) === '1';
  } catch {
    return false;
  }
};
const lockChat = (): void => {
  try {
    localStorage.setItem(LOCK_KEY, '1');
  } catch {
    /* private mode: locked for this page only */
  }
};

export type SayResult = 'sent' | 'empty' | 'slow' | 'locked' | 'blocked' | 'offline';

export class Multiplayer {
  readonly peers = new Map<number, Peer>();
  me: { id: number; name: string; room: number } | null = null;
  status: 'connecting' | 'on' | 'offline' = 'connecting';
  on: Partial<MpEvents> = {};
  private ws: WebSocket | null = null;
  private room = 0;
  private tries = 0;
  private last: State | null = null;
  private lastT = 0;
  private pingT = 0;
  private chatT = -1e9;
  private locked = chatLocked();
  /** where you were on the last frame (sent or not) */
  private cur: State | null = null;
  /** left the room because the tab's in the background */
  private away = false;
  private awayT = 0;
  private retryT = 0;

  constructor(
    private readonly base: string,
    private readonly lookNow: () => number[],
  ) {}

  start(): void {
    document.addEventListener('visibilitychange', () => {
      clearTimeout(this.awayT);
      if (document.hidden) this.awayT = window.setTimeout(() => document.hidden && this.leave(), AWAY_MS);
      else if (this.away) {
        this.away = false;
        this.tries = 0;
        this.connect();
      }
    });
    this.connect();
  }

  /** Leave the room for now (the tab's been in the background a while). */
  private leave(): void {
    this.away = true;
    clearTimeout(this.retryT);
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.onclose = null;
      try {
        ws.close(1000, 'away');
      } catch {
        /* gone */
      }
    }
    for (const id of [...this.peers.keys()]) this.on.leave?.(id);
    this.peers.clear();
    this.me = null;
    this.status = 'connecting';
    this.on.status?.();
  }

  get chatIsLocked(): boolean {
    return this.locked;
  }

  private connect(): void {
    clearTimeout(this.retryT);
    if (this.away) return;
    this.status = 'connecting';
    let ws: WebSocket;
    try {
      ws = new WebSocket(`${this.base}/room/${this.room}`);
    } catch {
      this.retry();
      return;
    }
    this.ws = ws;
    let opened = false;
    let full = false;
    ws.onopen = () => {
      opened = true;
      this.tries = 0;
      this.last = null;
      // where you are (standing still) so you show up for everyone before you've moved
      const s = this.cur ? this.cur.map((v, i) => (i >= 4 && i <= 6 ? 0 : Math.round(v * 100) / 100)) : undefined;
      ws.send(JSON.stringify({ t: 'hello', look: this.lookNow(), lock: this.locked ? 1 : 0, s }));
    };
    ws.onmessage = (e) => {
      if (typeof e.data !== 'string' || e.data === 'pong') return;
      let d: { t?: string; [k: string]: unknown };
      try {
        d = JSON.parse(e.data);
      } catch {
        return;
      }
      if (d.t === 'full') {
        full = true;
        this.room = Number(d.next) || this.room + 1;
        return;
      }
      this.handle(d);
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      for (const id of [...this.peers.keys()]) this.on.leave?.(id);
      this.peers.clear();
      this.me = null;
      if (full && this.room < MAX_ROOMS) return this.connect();
      if (opened) this.room = 0;
      this.retry();
    };
  }

  private retry(): void {
    const wait = [3000, 10000, 30000, 90000][this.tries++];
    if (wait === undefined) {
      this.status = 'offline';
      this.on.status?.();
      return;
    }
    this.status = 'connecting';
    this.on.status?.();
    this.retryT = window.setTimeout(() => this.connect(), wait);
  }

  private handle(d: { t?: string; [k: string]: unknown }): void {
    const now = performance.now();
    switch (d.t) {
      case 'hi': {
        this.me = { id: Number(d.id), name: String(d.name), room: Number(d.room) };
        this.status = 'on';
        this.on.hi?.(this.me);
        for (const r of (d.all as unknown[][]) ?? []) {
          const p: Peer = { id: Number(r[0]), name: String(r[1]), look: cleanLook(r[2]), s: (r[3] as State | null) ?? null, t: now };
          this.peers.set(p.id, p);
          this.on.join?.(p);
        }
        this.on.status?.();
        break;
      }
      case 'j': {
        const p: Peer = { id: Number(d.id), name: String(d.name), look: cleanLook(d.look), s: cleanState(d.s), t: now };
        this.peers.set(p.id, p);
        this.on.join?.(p);
        this.on.status?.();
        break;
      }
      case 'l':
        this.peers.delete(Number(d.id));
        this.on.leave?.(Number(d.id));
        this.on.status?.();
        break;
      case 'w':
        for (const r of (d.s as number[][]) ?? []) {
          const p = this.peers.get(r[0]!);
          if (!p) continue;
          p.s = r.slice(1);
          p.t = now;
        }
        break;
      case 'lk': {
        const p = this.peers.get(Number(d.id));
        if (p) {
          p.look = cleanLook(d.look);
          this.on.look?.(p.id, p.look);
        }
        break;
      }
      case 'c':
        this.on.chat?.(Number(d.id), String(d.m));
        break;
      case 'lock':
        this.locked = true;
        lockChat();
        this.on.lock?.();
        break;
      case 'slow':
        this.on.slow?.();
        break;
    }
  }

  private put(msg: unknown): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !this.me) return false;
    this.ws.send(typeof msg === 'string' ? msg : JSON.stringify(msg));
    return true;
  }

  /** Call every frame with where you are; sends only what the others need (see the top). */
  update(s: State): void {
    this.cur = s;
    if (!this.me) return;
    const now = performance.now();
    if (now - this.pingT > 25000) {
      this.pingT = now;
      this.put('ping');
    }
    const L = this.last;
    let need = false;
    let urgent = false;
    if (!L) need = urgent = true;
    else {
      const age = Math.min(1, (now - this.lastT) / 1000);
      const ex = L[0]! + L[4]! * age - s[0]!;
      const ey = L[1]! + L[5]! * age - s[1]!;
      const ez = L[2]! + L[6]! * age - s[2]!;
      let dyaw = Math.abs(s[3]! - L[3]!) % (Math.PI * 2);
      if (dyaw > Math.PI) dyaw = Math.PI * 2 - dyaw;
      const dv = Math.hypot(s[4]! - L[4]!, s[5]! - L[5]!, s[6]! - L[6]!);
      if (s[7] !== L[7]) need = urgent = true;
      else if (Math.hypot(ex, ez) > 0.25 || Math.abs(ey) > 0.4 || dyaw > 0.15 || dv > 0.5) need = true;
      // stopped: say so at once (otherwise they'd see you slide on)
      if (Math.hypot(s[4]!, s[6]!) < 0.05 && Math.hypot(L[4]!, L[6]!) >= 0.05) need = urgent = true;
    }
    if (!need || (!urgent && now - this.lastT < SEND_MS) || now - this.lastT < 60) return;
    const r = s.map((v) => Math.round(v * 100) / 100);
    if (this.put({ t: 's', s: r })) {
      this.last = r;
      this.lastT = now;
    }
  }

  sendLook(look: number[]): void {
    this.put({ t: 'look', look });
  }

  /** Say something. A line the filter catches isn't sent, and locks chat in this browser. */
  say(text: string): SayResult {
    if (this.locked) return 'locked';
    const m = cleanChat(text, CHAT_MAX);
    if (!m) return 'empty';
    if (isBlocked(m)) {
      this.locked = true;
      lockChat();
      return 'blocked';
    }
    const now = performance.now();
    if (now - this.chatT < CHAT_GAP_MS) return 'slow';
    if (!this.put({ t: 'c', m })) return 'offline';
    this.chatT = now;
    return 'sent';
  }
}
