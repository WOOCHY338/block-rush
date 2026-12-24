// The game owner's secret key, kept only in the owner's browser. Opening `<site>/#admin=<key>` once
// stores it; the server decides whether it is valid (claim_admin in supabase/schema.sql).
const KEY = 'br.adminKey';

/** Move a key from the address bar into storage. Must run before Supabase reads the URL hash. */
export function takeAdminKey() {
  const m = /^#admin=([A-Za-z0-9_-]{20,100})$/.exec(location.hash);
  if (!m) return;
  try { localStorage.setItem(KEY, m[1]); } catch { /* private mode */ }
  history.replaceState(null, '', location.pathname + location.search);
}

export function adminKey(): string | null {
  try { return localStorage.getItem(KEY); } catch { return null; }
}
