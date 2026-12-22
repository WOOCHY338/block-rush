// Persistent client settings with a tiny subscribe API.
export interface Settings {
  shake: boolean;
  flash: boolean;
  afterimage: boolean;
  zoom: 'near' | 'far';
  touch: 'auto' | 'on' | 'off';
  names: boolean;
  fps: boolean;
}

const KEY = 'br.settings';
const DEFAULTS: Settings = { shake: true, flash: true, afterimage: true, zoom: 'near', touch: 'auto', names: true, fps: false };

let cur: Settings = DEFAULTS;
try { cur = { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') }; } catch { cur = DEFAULTS; }
const subs = new Set<() => void>();

export const settings = {
  get: () => cur,
  set(p: Partial<Settings>) {
    cur = { ...cur, ...p };
    localStorage.setItem(KEY, JSON.stringify(cur));
    subs.forEach((f) => f());
  },
  subscribe(f: () => void) { subs.add(f); return () => { subs.delete(f); }; },
};
