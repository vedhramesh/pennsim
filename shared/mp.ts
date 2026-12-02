// Multiplayer protocol, shared by the game (src/net) and the server (server/). JSON over one
// WebSocket per player. Cloudflare's free plan bills what players send (20 incoming messages = 1
// request, 100k requests a day) and not what the server sends, so the game only sends when you
// change (at most 4 times a second), and the server batches everyone's changes 5 times a second.
//
// game -> server
//   { t: 'hello', look: Look, lock: 0 | 1, s?: State }     first thing after connecting (s: where you are)
//   { t: 's', s: State }                                   you moved / changed
//   { t: 'look', look: Look }                              you changed clothes / hair
//   { t: 'c', m: string }                                  chat
//   'ping'                                                 keep-alive (answered without waking the server)
// server -> game
//   { t: 'full', next: room }                              this room is full, try that one
//   { t: 'hi', id, name, room, all: [[id, name, look, State | null]] }
//   { t: 'j', id, name, look, s } / { t: 'l', id }         someone joined (s: where, or null) / left
//   { t: 'w', s: [[id, ...State]] }                        everyone who changed since the last batch
//   { t: 'lk', id, look }                                  someone changed clothes
//   { t: 'c', id, m }                                      chat (yours comes back too)
//   { t: 'lock' }                                          your chat is locked (the filter caught you)
//   { t: 'slow' }                                          you're chatting too fast

/** [x, y, z, facing, vx, vy, vz, flags]; positions to the centimetre */
export type State = number[];
export const FLAG = { ground: 1, flying: 2, riding: 4 } as const;

export const ROOM_CAP = 50;
export const MAX_ROOMS = 20;
export const TICK_MS = 200;
export const SEND_MS = 250;
export const CHAT_MAX = 120;
/** the server drops a socket that's sent nothing (not even a ping) for this long: a dead laptop, lost wifi */
export const IDLE_MS = 120_000;
/** a tab that's been in the background this long leaves the room (and rejoins when you come back) */
export const AWAY_MS = 60_000;
/** at most one chat line this often (the server enforces a little less, for lag) */
export const CHAT_GAP_MS = 1500;

/** A state off the wire, or null if it isn't one. */
export function cleanState(s: unknown): State | null {
  if (!Array.isArray(s) || s.length !== 8) return null;
  const out: number[] = [];
  for (const v of s) {
    if (typeof v !== 'number' || !Number.isFinite(v) || Math.abs(v) > 1e5) return null;
    out.push(Math.round(v * 100) / 100);
  }
  out[7] = Math.max(0, Math.min(7, Math.round(out[7]!)));
  return out;
}

/** [outfit 0-2 (OUTFITS), skin 0-4 (SKINS), body 0-1 (BODIES), hair 0-5 (HAIRS), hair colour 0-5
 *  (HAIR_COLORS)]; an older game sends only the first two, and the rest default to 0 */
export type Look = [number, number, number, number, number];
export function cleanLook(l: unknown): Look {
  const a = Array.isArray(l) ? l : [];
  const n = (v: unknown, hi: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(hi, Math.round(v))) : 0);
  return [n(a[0], 2), n(a[1], 4), n(a[2], 1), n(a[3], 5), n(a[4], 5)];
}
