// Supabase connection config + the shared client (data backend and P2P signalling use the same one).
// Config sources, in order: localStorage override (Settings screen / ?sb= link), then build-time
// VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY.
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export interface SupabaseConfig { url: string; anonKey: string }

export const SUPABASE_KEY = 'br.supabase';

function clean(c: Partial<SupabaseConfig> | null | undefined): SupabaseConfig | null {
  const url = (c?.url ?? '').trim().replace(/\/+$/, '');
  const anonKey = (c?.anonKey ?? '').trim();
  if (!/^https?:\/\/[^\s]+$/.test(url) || anonKey.length < 20) return null;
  return { url, anonKey };
}

function envConfig(): SupabaseConfig | null {
  const env = (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env ?? {};
  return clean({ url: env.VITE_SUPABASE_URL, anonKey: env.VITE_SUPABASE_ANON_KEY });
}

/** Shareable link support: ?sb=<project url>&key=<anon key> is remembered as the override. */
function readLinkOverride() {
  try {
    const p = new URLSearchParams(location.search);
    const url = p.get('sb');
    if (url === null) return;
    const c = clean({ url, anonKey: p.get('key') ?? '' });
    if (c) localStorage.setItem(SUPABASE_KEY, JSON.stringify(c));
    p.delete('sb'); p.delete('key');
    const qs = p.toString();
    history.replaceState(null, '', location.pathname + (qs ? '?' + qs : '') + location.hash);
  } catch { /* not in a browser */ }
}

/** The user-entered override only (null when using the build default). */
export function supabaseOverride(): SupabaseConfig | null {
  try { return clean(JSON.parse(localStorage.getItem(SUPABASE_KEY) ?? 'null')); } catch { return null; }
}

/** Build-time config (null when the build was made without Supabase variables). */
export function supabaseBuildConfig(): SupabaseConfig | null {
  return envConfig();
}

let linkRead = false;
export function supabaseConfig(): SupabaseConfig | null {
  if (!linkRead) { linkRead = true; readLinkOverride(); }
  return supabaseOverride() ?? envConfig();
}

/** Save (or clear with null) the override. The next getSupabase() call builds a new client. */
export function setSupabaseOverride(c: SupabaseConfig | null) {
  if (c) localStorage.setItem(SUPABASE_KEY, JSON.stringify(clean(c) ?? c));
  else localStorage.removeItem(SUPABASE_KEY);
  client = null;
  clientKey = '';
}

let client: SupabaseClient | null = null;
let clientKey = '';
let authErr: string | null | undefined;

/** Where OAuth (Google) sends the browser back to: this page without query/hash. */
export function authRedirectUrl(): string {
  return location.origin + location.pathname;
}

/**
 * An OAuth error the provider sent back in the URL (e.g. the Google account is already linked to
 * another user). Read once, before the client parses the URL; the URL is cleaned afterwards.
 */
export function takeAuthRedirectError(): string | null {
  if (authErr !== undefined) { const e = authErr; authErr = null; return e; }
  authErr = null;
  try {
    const q = new URLSearchParams(location.search);
    const h = new URLSearchParams(location.hash.replace(/^#/, ''));
    const code = q.get('error_code') ?? h.get('error_code');
    const desc = q.get('error_description') ?? h.get('error_description') ?? q.get('error') ?? h.get('error');
    if (!code && !desc) return null;
    for (const k of ['error', 'error_code', 'error_description', 'state']) q.delete(k);
    const qs = q.toString();
    history.replaceState(null, '', location.pathname + (qs ? '?' + qs : ''));
    return `${code ?? ''} ${desc ?? ''}`.trim();
  } catch {
    return null;
  }
}

export function getSupabase(): SupabaseClient | null {
  const c = supabaseConfig();
  if (!c) return null;
  const key = c.url + '|' + c.anonKey;
  if (client && clientKey === key) return client;
  if (authErr === undefined) authErr = takeAuthRedirectError() ?? null;
  client = createClient(c.url, c.anonKey, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: 'pkce', storageKey: 'br.sb.auth' },
    // worker: heartbeats from a Web Worker, so a host whose tab is in the background (throttled
    // timers) does not drop off Realtime and vanish from the room list / stop answering joins
    realtime: { params: { eventsPerSecond: 20 }, worker: true },
  });
  clientKey = key;
  return client;
}

/** Probe a project: is it reachable and is the BLOCK RUSH schema installed? */
export async function testSupabase(c: SupabaseConfig, timeoutMs = 5000): Promise<{ ok: boolean; error?: string }> {
  const cc = clean(c);
  if (!cc) return { ok: false, error: '주소(https://xxxx.supabase.co)와 anon 키를 정확히 입력해 주세요.' };
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetch(cc.url + '/rest/v1/maps?select=id&limit=1', {
      headers: { apikey: cc.anonKey, Authorization: 'Bearer ' + cc.anonKey },
      signal: ctl.signal,
    });
    if (r.ok) return { ok: true };
    if (r.status === 401 || r.status === 403) return { ok: false, error: 'anon 키가 올바르지 않아요.' };
    if (r.status === 404) return { ok: false, error: '프로젝트에 BLOCK RUSH 스키마가 없어요. supabase/schema.sql을 SQL 편집기에서 실행해 주세요.' };
    if (r.status === 540 || r.status === 503) return { ok: false, error: '프로젝트가 일시 중지되어 있어요. Supabase 대시보드에서 다시 시작해 주세요.' };
    return { ok: false, error: `연결 실패 (${r.status})` };
  } catch {
    return { ok: false, error: '그 주소에 연결할 수 없어요.' };
  } finally {
    clearTimeout(t);
  }
}
