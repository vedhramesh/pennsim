// Penn Simulator's multiplayer server (Cloudflare Worker + Durable Objects, free plan).
//
// GET  /room/<n>  (WebSocket)  join room n (0, 1, 2...); a full room says so and names the next one
// POST /visit                  count a visit, answer { visits }
//
// Each room is one Durable Object holding up to ROOM_CAP players. It uses the WebSocket
// hibernation API: with nobody sending, it sleeps and costs nothing; players' last positions
// live on their sockets (serializeAttachment), so they survive a nap. Keep-alive pings are
// answered by Cloudflare without waking it. Positions are rebroadcast in batches every TICK_MS
// while anyone is moving (outgoing messages are free; only what players send is billed).
// Chat goes through the same filter as the game; a line it catches is dropped and locks chat
// on that connection (the game then locks it in that browser). A socket that's gone quiet for
// IDLE_MS (no moves, no pings: the laptop died or the wifi went) is dropped, checked when someone
// joins and every 30 s while anyone's moving, so dead players don't pile up in the count.
import { DurableObject } from 'cloudflare:workers';
import { cleanChat, isBlocked } from '../../shared/chatFilter';
import { CHAT_GAP_MS, CHAT_MAX, IDLE_MS, MAX_ROOMS, ROOM_CAP, TICK_MS, cleanLook, cleanState, type Look, type State } from '../../shared/mp';

interface Env {
  ROOM: DurableObjectNamespace<Room>;
  STATS: DurableObjectNamespace<Stats>;
  ORIGINS: string;
}

const okOrigin = (origin: string | null, env: Env) =>
  !!origin && (env.ORIGINS.split(',').includes(origin) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin));

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const origin = req.headers.get('Origin');
    const cors = { 'Access-Control-Allow-Origin': origin ?? '*', 'Access-Control-Allow-Methods': 'POST, OPTIONS', Vary: 'Origin' };
    if (url.pathname === '/visit') {
      if (!okOrigin(origin, env)) return new Response('no', { status: 403 });
      if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
      if (req.method !== 'POST') return new Response('POST only', { status: 405, headers: cors });
      const visits = await env.STATS.get(env.STATS.idFromName('stats')).visit();
      return Response.json({ visits }, { headers: cors });
    }
    const m = url.pathname.match(/^\/room\/(\d{1,2})$/);
    if (m) {
      if (!okOrigin(origin, env)) return new Response('no', { status: 403 });
      if (req.headers.get('Upgrade') !== 'websocket') return new Response('WebSocket only', { status: 426 });
      const n = Number(m[1]);
      if (n >= MAX_ROOMS) return new Response('no such room', { status: 404 });
      return env.ROOM.get(env.ROOM.idFromName(`room-${n}`)).fetch(req);
    }
    return new Response('Penn Simulator multiplayer server', { status: 200 });
  },
};

/** What a player's socket remembers (survives the room hibernating). */
interface Who {
  id: number;
  name: string;
  look: Look;
  s: State | null;
  /** said hello yet */
  in: 0 | 1;
  lock: 0 | 1;
  lastChat: number;
  room: number;
  /** Date.now() of their last message */
  seen: number;
}

export class Room extends DurableObject<Env> {
  private dirty = new Set<WebSocket>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private idle = 0;
  private pruneT = 0;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  private who(ws: WebSocket): Who | null {
    return (ws.deserializeAttachment() as Who | null) ?? null;
  }

  private players(): [WebSocket, Who][] {
    const out: [WebSocket, Who][] = [];
    for (const ws of this.ctx.getWebSockets()) {
      const w = this.who(ws);
      if (w?.in) out.push([ws, w]);
    }
    return out;
  }

  private send(ws: WebSocket, msg: unknown): void {
    try {
      ws.send(typeof msg === 'string' ? msg : JSON.stringify(msg));
    } catch {
      /* gone */
    }
  }

  private broadcast(msg: unknown, except?: WebSocket): void {
    const s = JSON.stringify(msg);
    for (const [ws] of this.players()) if (ws !== except) this.send(ws, s);
  }

  async fetch(req: Request): Promise<Response> {
    const n = Number(new URL(req.url).pathname.split('/')[2]);
    const pair = new WebSocketPair();
    const [client, server] = [pair[0], pair[1]];
    this.prune(true);
    this.ctx.acceptWebSocket(server);
    const others = this.ctx.getWebSockets().filter((ws) => ws !== server && this.who(ws));
    if (others.length >= ROOM_CAP) {
      server.serializeAttachment(null);
      this.send(server, { t: 'full', next: n + 1 });
      server.close(4001, 'full');
      return new Response(null, { status: 101, webSocket: client });
    }
    const taken = new Set(others.map((ws) => this.who(ws)?.id));
    let id = 1;
    while (taken.has(id)) id++;
    const who: Who = { id, name: '', look: [0, 2, 0, 0, 0], s: null, in: 0, lock: 0, lastChat: 0, room: n, seen: Date.now() };
    server.serializeAttachment(who);
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    if (typeof raw !== 'string' || raw.length > 800) return;
    let d: { t?: unknown; s?: unknown; look?: unknown; lock?: unknown; m?: unknown };
    try {
      d = JSON.parse(raw);
    } catch {
      return;
    }
    const w = this.who(ws);
    if (!w) return;
    if (d.t === 'hello') {
      if (w.in) return;
      w.in = 1;
      w.look = cleanLook(d.look);
      w.lock = d.lock ? 1 : 0;
      w.seen = Date.now();
      // where they are, so everyone can place them before they've moved
      w.s = cleanState(d.s) ?? w.s;
      const names = new Set(this.players().map(([, o]) => o.name));
      do w.name = `Quaker ${1000 + Math.floor(Math.random() * 9000)}`;
      while (names.has(w.name));
      ws.serializeAttachment(w);
      const all = this.players()
        .filter(([o]) => o !== ws)
        .map(([, o]) => [o.id, o.name, o.look, o.s]);
      this.send(ws, { t: 'hi', id: w.id, name: w.name, room: w.room, all });
      this.broadcast({ t: 'j', id: w.id, name: w.name, look: w.look, s: w.s }, ws);
      return;
    }
    if (!w.in) return;
    if (d.t === 's') {
      const s = cleanState(d.s);
      if (!s) return;
      w.s = s;
      w.seen = Date.now();
      ws.serializeAttachment(w);
      this.dirty.add(ws);
      this.tick();
    } else if (d.t === 'look') {
      w.look = cleanLook(d.look);
      ws.serializeAttachment(w);
      this.broadcast({ t: 'lk', id: w.id, look: w.look }, ws);
    } else if (d.t === 'c' && typeof d.m === 'string') {
      if (w.lock) return this.send(ws, { t: 'lock' });
      const m = cleanChat(d.m, CHAT_MAX);
      if (!m) return;
      const now = Date.now();
      if (now - w.lastChat < CHAT_GAP_MS - 300) return this.send(ws, { t: 'slow' });
      if (isBlocked(m)) {
        w.lock = 1;
        ws.serializeAttachment(w);
        return this.send(ws, { t: 'lock' });
      }
      w.lastChat = now;
      ws.serializeAttachment(w);
      this.broadcast({ t: 'c', id: w.id, m });
    }
  }

  /** Batch out whoever changed, every TICK_MS while anyone's moving; then stop so the room can sleep. */
  private tick(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      const s: number[][] = [];
      for (const ws of this.dirty) {
        const w = this.who(ws);
        if (w?.in && w.s) s.push([w.id, ...w.s]);
      }
      this.dirty.clear();
      this.prune();
      if (s.length) {
        this.idle = 0;
        this.broadcast({ t: 'w', s });
      } else if (++this.idle > 10) {
        clearInterval(this.timer!);
        this.timer = null;
        this.idle = 0;
      }
    }, TICK_MS);
  }

  /** Drop sockets that have gone quiet (see the top); at most every 30 s unless forced. */
  private prune(force = false): void {
    const now = Date.now();
    if (!force && now - this.pruneT < 30_000) return;
    this.pruneT = now;
    for (const ws of this.ctx.getWebSockets()) {
      const w = this.who(ws);
      if (!w) continue;
      const ping = this.ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime() ?? 0;
      if (now - Math.max(w.seen ?? 0, ping) < IDLE_MS) continue;
      this.gone(ws);
      try {
        ws.close(4000, 'idle');
      } catch {
        /* already gone */
      }
    }
  }

  private gone(ws: WebSocket): void {
    const w = this.who(ws);
    this.dirty.delete(ws);
    ws.serializeAttachment(null);
    if (w?.in) this.broadcast({ t: 'l', id: w.id }, ws);
  }

  async webSocketClose(ws: WebSocket, code: number): Promise<void> {
    this.gone(ws);
    try {
      ws.close(code === 1005 || code === 1006 ? 1000 : code, 'bye');
    } catch {
      /* already closed */
    }
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    this.gone(ws);
  }
}

/** The visit counter: one number, saved on every visit (a tiny write; a once-a-minute save would
 *  lose whatever came in since the last one whenever the object went to sleep). */
export class Stats extends DurableObject<Env> {
  async visit(): Promise<number> {
    const n = ((await this.ctx.storage.get<number>('visits')) ?? 0) + 1;
    await this.ctx.storage.put('visits', n);
    return n;
  }
}
