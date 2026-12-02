import type { Manifest } from '../shared/format';
import { Game } from './core/Game';
import { BODIES, HAIR_COLORS, HAIRS, OUTFITS, SKINS } from './player/Human';
import { loadSettings, params, saveSettings } from './core/settings';
import './hero/builders';
import { fetchJson, setDataVersion } from './world/loader';
import { TimeOfDay } from './world/TimeOfDay';

const TIPS = [
  'Have fun larping as a finance bro',
  'High rise elevators are never stuck in this sim (there are none)',
  'F turns the PS2 filter on and off.',
  "The sculptures are gone so they don't sue me for copyright infringement",
];

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

/** The multiplayer server (server/): on by default on the real site; ?mp=off turns it off,
 *  ?mp=ws://127.0.0.1:8787 points at a local one (npm run dev in server/). Screenshot / scan runs
 *  (hud=0, scan=1) stay offline unless they name a server. */
function mpBase(): string | null {
  const p = params.get('mp');
  if (p === 'off') return null;
  if (p) return p.replace(/\/$/, '');
  if (params.get('hud') === '0' || params.get('scan') === '1') return null;
  return ((import.meta.env.VITE_MP_URL as string | undefined) ?? 'wss://mp.upennsim.com').replace(/\/$/, '');
}

/** The visit counter on the intro: counts once per browser tab session (reloads don't add one). */
async function showVisits(base: string): Promise<void> {
  const el = $('visits');
  try {
    let n = Number(sessionStorage.getItem('pennsim.visits') ?? 0);
    if (!n) {
      const r = await fetch(base.replace(/^ws/, 'http') + '/visit', { method: 'POST' });
      if (!r.ok) return;
      n = Number(((await r.json()) as { visits?: number }).visits ?? 0);
      if (n) sessionStorage.setItem('pennsim.visits', String(n));
    }
    if (n) el.textContent = `${n.toLocaleString()} visit${n === 1 ? '' : 's'} so far`;
  } catch {
    /* no server: no counter */
  }
}

/** Other players, chat and the room count (src/net, src/ui/Chat.ts). */
async function startMultiplayer(game: Game, base: string): Promise<void> {
  const [{ Multiplayer }, { RemotePlayers }, { Chat }] = await Promise.all([import('./net/Multiplayer'), import('./net/RemotePlayers'), import('./ui/Chat')]);
  const mp = new Multiplayer(base, () => game.netLook());
  const remotes = new RemotePlayers();
  game.scene.add(remotes.group);
  const chat = new Chat(mp, game.input.isTouch);
  const nameOf = (id: number) => (id === mp.me?.id ? mp.me.name : (mp.peers.get(id)?.name ?? 'someone'));
  mp.on = {
    hi: (me) => remotes.setSelf(game.character.root, me.name),
    join: (p) => remotes.add(p),
    leave: (id) => remotes.remove(id),
    look: (id, l) => remotes.setLook(id, l),
    chat: (id, m) => {
      chat.line(nameOf(id), m, id === mp.me?.id);
      if (id === mp.me?.id) remotes.saySelf(m);
      else remotes.say(id, m);
    },
    lock: () => chat.system("Chat's locked on this browser."),
    slow: () => chat.system('Slow down a sec.'),
    status: () => {
      chat.refresh();
      if (!mp.me) remotes.setSelf(game.character.root, null);
    },
  };
  game.onEnter = () => chat.open();
  game.minimap.others = () => remotes.positions();
  game.onLookChange = () => mp.sendLook(game.netLook());
  chat.onOpenChange = (open) => {
    game.input.enabled = !open;
    game.input.typing = open;
    game.input.clearKeys();
  };
  game.frameHooks.push((dt) => {
    remotes.rain = game.weather.raining;
    mp.update(game.netState(dt));
    remotes.update(dt, game.camera.position);
  });
  mp.start();
}

function hasWebGL2(): boolean {
  try {
    const c = document.createElement('canvas');
    return !!c.getContext('webgl2');
  } catch {
    return false;
  }
}

async function boot(): Promise<void> {
  $('loading-tip').textContent = TIPS[Math.floor(Math.random() * TIPS.length)]!;
  if (!hasWebGL2()) {
    $('loading').classList.add('hidden');
    $('unsupported').classList.remove('hidden');
    return;
  }
  const fill = $('loading-fill');
  const text = $('loading-text');
  const progress = (f: number, msg: string) => {
    fill.style.width = `${Math.round(f * 100)}%`;
    text.textContent = msg;
  };
  progress(0.02, 'Fetching manifest...');
  let manifest: Manifest;
  try {
    // always fresh; its fingerprint then versions every other file (src/world/loader.ts)
    manifest = await fetchJson<Manifest>('data/manifest.json', true);
    setDataVersion(manifest.build ?? manifest.builtAt);
  } catch (e) {
    text.textContent = `Couldn't load the campus data (${(e as Error).message}). Did you run npm run build:data?`;
    return;
  }
  const settings = loadSettings();
  const game = new Game($<HTMLCanvasElement>('view'), manifest, settings);
  (window as unknown as { game: Game }).game = game;
  try {
    await game.start(progress);
  } catch (e) {
    console.error(e);
    text.textContent = `Something broke while building the campus: ${(e as Error).message}`;
    return;
  }
  wireSettings(game);
  // the intro: the controls, and multiplayer or solo (screenshot runs with hud=0 skip it, and stay
  // solo unless they name a server with ?mp=)
  let multiplayer = params.get('hud') === '0' ? !!params.get('mp') : true;
  if (params.get('hud') !== '0') {
    const touch = game.input.isTouch;
    $('controls-desk').classList.toggle('hidden', touch);
    $('controls-touch').classList.toggle('hidden', !touch);
    // two ways in: multiplayer or solo (your last pick is highlighted; Enter starts it)
    const canMp = !!mpBase();
    const mpBtn = $<HTMLButtonElement>('go-mp');
    const soloBtn = $<HTMLButtonElement>('go-solo');
    mpBtn.classList.toggle('hidden', !canMp);
    if (!canMp) soloBtn.querySelector('span')!.textContent = 'Start';
    let lastMode = 'mp';
    try {
      lastMode = localStorage.getItem('pennsim.mode') ?? 'mp';
    } catch {
      /* private mode */
    }
    let pick: HTMLButtonElement = canMp && lastMode !== 'solo' ? mpBtn : soloBtn;
    const highlight = (b: HTMLButtonElement) => {
      pick = b;
      mpBtn.classList.toggle('picked', b === mpBtn);
      soloBtn.classList.toggle('picked', b === soloBtn);
    };
    highlight(pick);
    $('start-text').textContent = touch ? '' : canMp ? '← → to choose · Enter to start' : 'Enter to start';
    for (const id of ['loading-fill', 'loading-text', 'loading-tip']) ($(id).parentElement?.classList.contains('bar') ? $(id).parentElement! : $(id)).classList.add('hidden');
    $('intro').classList.remove('hidden');
    const base = mpBase();
    if (base) void showVisits(base);
    const screen = $('loading');
    screen.classList.add('ready');
    game.input.enabled = false;
    (document.body as HTMLElement).dataset.ready = '1';
    multiplayer = await new Promise<boolean>((go) => {
      const done = (b: HTMLButtonElement) => {
        window.removeEventListener('keydown', key);
        try {
          localStorage.setItem('pennsim.mode', b === mpBtn ? 'mp' : 'solo');
        } catch {
          /* private mode */
        }
        go(b === mpBtn);
      };
      const key = (e: KeyboardEvent) => {
        if (canMp && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Tab', 'KeyA', 'KeyD'].includes(e.code)) {
          e.preventDefault();
          highlight(pick === mpBtn ? soloBtn : mpBtn);
        } else if (e.key === 'Enter' || e.code === 'Space') {
          e.preventDefault();
          done(pick);
        }
      };
      window.addEventListener('keydown', key);
      for (const b of [mpBtn, soloBtn])
        b.addEventListener('click', (e) => {
          e.preventDefault();
          done(b);
        });
    });
    game.input.enabled = true;
    // sound can only start from a click / tap / key: this one
    game.sound.start(game.settings.volume ?? 0.7);
  }
  $('loading').classList.add('hidden');
  if (params.get('hud') !== '0') $('hud').classList.remove('hidden');
  else $('touch').classList.add('hidden');
  if (!game.input.isTouch && params.get('hud') !== '0') {
    $('help').classList.remove('hidden');
    setTimeout(() => $('help').classList.add('hidden'), 9000);
  }
  if (params.get('scan') === '1') (await import('./debug/colscan')).installScanner(game);
  const mpb = mpBase();
  if (mpb && multiplayer) await startMultiplayer(game, mpb).catch((e) => console.warn('multiplayer failed', e));
  (document.body as HTMLElement).dataset.ready = '1';
}

function wireSettings(game: Game): void {
  const s = game.settings;
  const look = $<HTMLSelectElement>('set-look');
  const shadows = $<HTMLInputElement>('set-shadows');
  const outfit = $<HTMLSelectElement>('set-outfit');
  const skin = $<HTMLSelectElement>('set-skin');
  for (const o of OUTFITS) outfit.add(new Option(o.name, o.id));
  SKINS.forEach((k, i) => skin.add(new Option(k.name, String(i))));
  const body = $<HTMLSelectElement>('set-body');
  const hair = $<HTMLSelectElement>('set-hair');
  const hairColor = $<HTMLSelectElement>('set-haircolor');
  BODIES.forEach((k, i) => body.add(new Option(k.name, String(i))));
  HAIRS.forEach((k, i) => hair.add(new Option(k.name, String(i))));
  HAIR_COLORS.forEach((k, i) => hairColor.add(new Option(k.name, String(i))));
  const st = game.style();
  body.value = String(st.body);
  hair.value = String(st.hair);
  hairColor.value = String(st.hairColor);
  const mode = $<HTMLSelectElement>('set-time');
  const hour = $<HTMLInputElement>('set-hour');
  const hourLabel = $('slider-label');
  const rowSlider = $('row-slider');
  const sens = $<HTMLInputElement>('set-sens');
  const invert = $<HTMLInputElement>('set-invert');
  const fps = $<HTMLInputElement>('set-fps');
  const vol = $<HTMLInputElement>('set-volume');
  vol.value = String(s.volume ?? 0.7);
  vol.oninput = () => {
    s.volume = Number(vol.value);
    game.sound.setVolume(s.volume);
    saveSettings(s);
  };
  look.value = game.pipeline.mode;
  shadows.checked = game.shadows.enabled;
  outfit.value = s.outfit;
  skin.value = String(s.skin);
  mode.value = game.time.mode;
  hour.value = String(game.time.manualHour);
  sens.value = String(s.sensitivity);
  invert.checked = s.invertY;
  fps.checked = s.showFps;
  const syncSlider = () => {
    rowSlider.classList.toggle('hidden', mode.value !== 'manual');
    hourLabel.textContent = TimeOfDay.formatHour(Number(hour.value));
  };
  syncSlider();
  look.onchange = () => game.setLook(look.value as Game['pipeline']['mode']);
  const sw = $<HTMLInputElement>('filter-check');
  sw.checked = game.pipeline.mode === 'ps2';
  sw.onchange = () => game.setLook(sw.checked ? 'ps2' : 'hd');
  game.onLook = (m) => {
    look.value = m;
    sw.checked = m === 'ps2';
  };
  shadows.onchange = () => game.setShadows(shadows.checked);
  const wear = () =>
    game.setOutfit(outfit.value as Game['settings']['outfit'], Number(skin.value), { body: Number(body.value), hair: Number(hair.value), hairColor: Number(hairColor.value) });
  for (const el of [outfit, skin, body, hair, hairColor]) el.onchange = wear;
  mode.onchange = () => {
    game.time.mode = mode.value as Game['time']['mode'];
    s.timeMode = game.time.mode;
    saveSettings(s);
    syncSlider();
  };
  hour.oninput = () => {
    game.time.manualHour = Number(hour.value);
    s.manualHour = game.time.manualHour;
    saveSettings(s);
    syncSlider();
  };
  sens.oninput = () => {
    s.sensitivity = Number(sens.value);
    game.input.sensitivity = s.sensitivity;
    saveSettings(s);
  };
  invert.onchange = () => {
    s.invertY = invert.checked;
    game.input.invertY = s.invertY;
    saveSettings(s);
  };
  fps.onchange = () => {
    s.showFps = fps.checked;
    saveSettings(s);
  };
  $('btn-settings').onclick = () => game.toggleMenu(true);
  // photo mode
  $('btn-photo').onclick = () => game.togglePhoto(true);
  $('ph-exit').onclick = () => game.togglePhoto(false);
  $('ph-shutter').onclick = () => game.snap();
  const phFreeze = $('ph-freeze');
  phFreeze.onclick = () => game.setPhotoFreeze(!phFreeze.classList.contains('on'));
  const phHide = $('ph-hide');
  phHide.onclick = () => game.setPhotoHide(!phHide.classList.contains('on'));
  $<HTMLInputElement>('ph-time').oninput = (e) => game.setPhotoHour(Number((e.target as HTMLInputElement).value));
  $<HTMLInputElement>('ph-fov').oninput = (e) => game.setPhotoFov(Number((e.target as HTMLInputElement).value));
  for (const id of ['ph-exit', 'ph-shutter', 'ph-freeze', 'ph-hide', 'btn-photo']) $(id).addEventListener('pointerdown', (e) => e.stopPropagation());
  $('btn-close-settings').onclick = () => game.toggleMenu(false);
  $('minimap').onclick = () => game.toggleBigMap(true);
  $('btn-close-map').onclick = () => game.toggleBigMap(false);
}

boot();
