// Supabase connection config + the shared client (data backend and P2P signalling use the same one).
// Config sources, in order: localStorage override (?sb= link), then build-time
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

let linkRead = false;
export function supabaseConfig(): SupabaseConfig | null {
  if (!linkRead) { linkRead = true; readLinkOverride(); }
  return supabaseOverride() ?? envConfig();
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
