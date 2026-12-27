// Reports the open screen and what was started (solo run, race, editor...) for the owner's dashboard.
// At most one small request a minute, only while the game is visible.
import { getState, selfId, subscribe, type AppState } from './app.ts';

const EVERY = 60_000, SOON = 4_000;
const KIND: Record<string, string> = { solo: 'solo', race: 'race', room: 'room', editor: 'edit', replay: 'replay', tutorial: 'tutorial' };

let queue: [string, string | null][] = [];
let last = '';
let owner = '';       // account the queue belongs to
let seenResult = '';
let timer: ReturnType<typeof setTimeout> | null = null;
let off = false;

/** The map a screen is about, if any (drafts and room screens have none). */
function refOf(s: AppState): string | null {
  const c = s.screen;
  if (c.name === 'race') return s.race?.start.mapId ?? null;
  return c.name === 'solo' || c.name === 'map' || c.name === 'replay' ? c.id : null;
}

export function note(kind: string, ref: string | null = null) {
  queue.push([kind, ref]);
  if (queue.length > 20) queue.shift();
  schedule(SOON); // settle first: quick clicks through menus become one request
}

function schedule(ms: number) {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => void send(), ms);
}

async function send(away = false) {
  schedule(EVERY);
  const s = getState();
  if (off || (!away && document.visibilityState !== 'visible') || !s.me || s.backend?.mode !== 'online') return;
  const events = queue, who = owner;
  queue = [];
  try { await s.backend.track(away ? 'away' : s.screen.name, away ? null : refOf(s), events); }
  catch (e) {
    if (who === owner) queue = [...events, ...queue].slice(-20);
    // the database has no track() yet: stop asking until the next visit
    if (/could not find|does not exist/i.test(String(e))) off = true;
  }
}

function onState() {
  const s = getState();
  const me = s.me?.profile.id ?? '';
  if (me !== owner) { owner = me; queue = []; last = ''; }
  if (!me) return;
  const res = s.result;
  if (res && res.raceId !== seenResult) {
    seenResult = res.raceId;
    if (res.rows.some((r) => r.userId === selfId() && r.finished)) note('clear', res.mapId);
  }
  const c = s.screen;
  if (c.name === 'race' && !s.race) return; // on the way out of a race
  const key = c.name + '|' + (c.name === 'race' ? s.race?.start.raceId : c.name === 'replay' ? c.id + c.userId : refOf(s));
  if (key === last) return;
  const fromRace = last.startsWith('race|');
  last = key;
  const kind = c.name === 'solo' && c.ghost ? 'ghost' : KIND[c.name];
  if (kind && !(kind === 'room' && fromRace)) note(kind, refOf(s)); // back in the same room is not news
  else schedule(SOON);
}

let started = false;
export function startTracking() {
  if (started) return;
  started = true;
  subscribe(onState);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') schedule(SOON);
    else void send(true);
  });
}
