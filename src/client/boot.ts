// Startup: pick the backend (game server if reachable, else offline), restore the account, connect realtime.
import { HttpBackend, LocalBackend, configuredServer, probeServer, type Backend } from './net/backend.ts';
import { net } from './net/socket.ts';
import { setState, getState, go, bindSocketEvents, wireRealtime, setMe, toast, errText } from './state/app.ts';
import { audio } from './game/audio/audio.ts';

export async function boot(serverOverride?: string) {
  wireRealtime();
  setState({ screen: { name: 'boot' } });
  const base = serverOverride ?? configuredServer();
  let backend: Backend;
  let note: string | null = null;
  if (await probeServer(base)) {
    backend = new HttpBackend(base);
  } else {
    backend = new LocalBackend();
    note = base
      ? `게임 서버(${base})에 연결할 수 없어 오프라인 모드로 실행 중이에요.`
      : '게임 서버가 없어 오프라인 모드로 실행 중이에요. 혼자 달리기, 맵 제작, 꾸미기는 그대로 즐길 수 있어요.';
  }
  net.disconnect();
  setState({ backend, serverNote: note, room: null, chat: [], race: null, result: null, me: null });
  if (!backend.hasAccount()) {
    go({ name: 'welcome' });
    return;
  }
  try {
    setMe(await backend.me());
  } catch (e) {
    if (!backend.hasAccount()) { go({ name: 'welcome' }); return; }
    toast(errText(e), 'bad');
    go({ name: 'welcome' });
    return;
  }
  connectRealtime();
  go({ name: 'menu' });
  audio.music('menu');
}

export function connectRealtime() {
  const backend = getState().backend;
  if (backend?.mode !== 'online' || !backend.token()) return;
  net.connect(backend.base, backend.token()!);
  bindSocketEvents();
}
