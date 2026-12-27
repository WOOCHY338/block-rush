// Coarse device label for the owner's dashboard, e.g. 'phone/android' or 'pc/windows'.
// Only this label is sent to the server: no user agent, model or version. The same list is in track() in supabase/schema.sql.
export const DEVICES = [
  'phone/android', 'phone/iphone', 'phone/other', 'tablet/android', 'tablet/ipad', 'tablet/other',
  'pc/windows', 'pc/mac', 'pc/chromeos', 'pc/linux', 'pc/other',
] as const;
export type Device = (typeof DEVICES)[number];

export interface DeviceHints {
  userAgent: string;
  /** navigator.userAgentData (Chromium only) */
  uaMobile?: boolean;
  uaPlatform?: string;
  maxTouchPoints?: number;
  /** screen size in CSS pixels */
  width?: number;
  height?: number;
}

export function detectDevice(h: DeviceHints): Device | null {
  const ua = h.userAgent, platform = h.uaPlatform ?? '';
  if (!ua && !platform) return null;
  const touch = h.maxTouchPoints ?? 0;
  const short = Math.min(h.width ?? 0, h.height ?? 0);
  const small = short > 0 && short < 600;
  const mobile = h.uaMobile === true || /Mobile/i.test(ua);

  if (/iPad/.test(ua)) return 'tablet/ipad';
  if (/iPhone|iPod/.test(ua)) return 'phone/iphone';
  if (/Android/i.test(ua) || platform === 'Android') return mobile || (!/Android/i.test(ua) && small) ? 'phone/android' : 'tablet/android';
  if (/Windows/i.test(ua) || platform === 'Windows') return 'pc/windows';
  if (/CrOS/.test(ua) || /^Chrom(e|ium) ?OS$/i.test(platform)) return 'pc/chromeos';
  // iPadOS, and an iPhone asked for the desktop site, call themselves a Mac; no Mac has a touch screen
  if (/Macintosh|Mac OS X/.test(ua) || platform === 'macOS') return touch > 1 ? (small ? 'phone/iphone' : 'tablet/ipad') : 'pc/mac';
  if (mobile) return 'phone/other';
  if (/Tablet/i.test(ua)) return 'tablet/other';
  // Android in "desktop site" mode (the default on many tablets) calls itself Linux
  if (/Linux|X11/.test(ua) || platform === 'Linux') return touch > 0 ? (small ? 'phone/android' : 'tablet/android') : 'pc/linux';
  return 'pc/other';
}

let mine: Device | null | undefined;
/** This device, worked out once per visit. */
export function myDevice(): Device | null {
  if (mine !== undefined) return mine;
  if (typeof navigator === 'undefined') return null;
  const data = (navigator as { userAgentData?: { mobile?: boolean; platform?: string } }).userAgentData;
  const scr = typeof screen === 'undefined' ? undefined : screen;
  return (mine = detectDevice({
    userAgent: navigator.userAgent ?? '', uaMobile: data?.mobile, uaPlatform: data?.platform,
    maxTouchPoints: navigator.maxTouchPoints, width: scr?.width, height: scr?.height,
  }));
}

const KIND: Record<string, string> = { phone: '휴대폰', tablet: '태블릿', pc: 'PC' };
const SYSTEM: Record<string, string> = { android: 'Android', iphone: 'iPhone', ipad: 'iPad', windows: 'Windows', mac: 'Mac', chromeos: 'ChromeOS', linux: 'Linux' };
/** '휴대폰 · Android'; '' when unknown. */
export function deviceText(d: string | null | undefined): string {
  const [kind, system] = (d ?? '').split('/');
  return !KIND[kind] ? '' : SYSTEM[system] ? `${KIND[kind]} · ${SYSTEM[system]}` : KIND[kind];
}
