import type { TimeMode } from '../world/TimeOfDay';
import type { RenderMode } from '../render/Ps2Pipeline';
import { OUTFITS, type OutfitId } from '../player/Human';

export interface Settings {
  /** old toggle, read once to migrate to `look` */
  crisp: boolean;
  look: RenderMode;
  shadows: boolean;
  outfit: OutfitId;
  skin: number;
  timeMode: TimeMode;
  manualHour: number;
  sensitivity: number;
  invertY: boolean;
  showFps: boolean;
}

const KEY = 'pennsim.settings.v1';
const DEFAULTS: Settings = { crisp: false, look: 'ps2', shadows: true, outfit: 'quarterzip', skin: 2, timeMode: 'golden', manualHour: 18.5, sensitivity: 1, invertY: false, showFps: false };

export function loadSettings(): Settings {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const saved = JSON.parse(raw) as Partial<Settings>;
      const s = { ...DEFAULTS, ...saved };
      if (!saved.look && saved.crisp) s.look = 'hd';
      // the black overcoat isn't a player outfit any more
      if (!OUTFITS.some((o) => o.id === s.outfit)) s.outfit = OUTFITS[0]!.id;
      return s;
    }
  } catch {
    /* storage can be unavailable (private mode, embedded); defaults are fine */
  }
  return { ...DEFAULTS };
}

export function saveSettings(s: Settings): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* ignore */
  }
}

/** URL overrides for testing/screenshots: ?hour=21&look=ps2|ps3|hd&shadows=0&outfit=hoodie&pos=x,z,deg&cam=yaw,pitch,dist&debug=top&hud=0&fps=1 */
export const params = new URLSearchParams(location.search);
