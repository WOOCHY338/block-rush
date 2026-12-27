// Startup: pick the backend (Supabase if configured + reachable, else offline), restore the account,
// then start the realtime layer (P2P rooms signal over Supabase Realtime with the same client).
import type { SupabaseClient } from '@supabase/supabase-js';
import { openBackend } from './net/backend.ts';
import { getSupabase } from './net/supabase.ts';
import { net } from './net/socket.ts';
import { setState, getState, go, bindSocketEvents, wireRealtime, setMe, toast, errText } from './state/app.ts';
import { startTracking } from './state/track.ts';
import { audio } from './game/audio/audio.ts';

export async function boot() {
  wireRealtime();
  startTracking();
  setState({ screen: { name: 'boot' } });
  const prev = getState().backend;
  if (prev) await prev.flush().catch(() => undefined);
  const { backend, note } = await openBackend();
  if ('onNotice' in backend) (backend as { onNotice: ((t: string) => void) | null }).onNotice = (t) => { toast(t, 'info'); void backend.me().then(setMe).catch(() => undefined); };
  net.disconnect();
  const authNote = backend.mode === 'online' ? note : null; // online + note = OAuth redirect error
  setState({ backend, serverNote: authNote ? null : note, room: null, chat: [], race: null, result: null, me: null });
  if (authNote) toast(authNote, 'bad');
  if (!backend.hasAccount()) {
    go({ name: 'welcome' });
    return;
  }
  try {
    setMe(await backend.me());
  } catch (e) {
    toast(errText(e), 'bad');
    go({ name: 'welcome' });
    return;
  }
  connectRealtime();
  go({ name: 'menu' });
  audio.music('menu');
}

/**
 * Online only: hand the shared Supabase client + my user id to the realtime layer.
 * Contract with net/socket.ts: `net.connect(supabase, userId)`.
 */
export function connectRealtime() {
  const backend = getState().backend;
  const sb = getSupabase();
  const uid = backend?.userId();
  if (backend?.mode !== 'online' || !sb || !uid) return;
  (net.connect as unknown as (sb: SupabaseClient, userId: string) => void).call(net, sb, uid);
  bindSocketEvents();
}
