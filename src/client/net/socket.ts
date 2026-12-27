// Room networking (공방), peer-to-peer. The room host's browser runs the authoritative HostRoom;
// members connect to it over WebRTC data channels. Signaling (room list + offer/answer) goes through
// Supabase Realtime presence/broadcast, or BroadcastChannel between tabs for local testing.
// The exported `net` keeps the old socket-style API: on / emit / call / serverNow / state / subscribe.
import { HostRoom, type LoadedMap, type RoomTransport } from '../../shared/room/host.ts';
import { randomId } from '../../shared/room/race.ts';
import type {
  Packet, Hello, CreateRoomReq, RoomSummary, MigratePayload, Snapshot, RaceStartPayload, ResumePayload,
} from '../../shared/protocol.ts';
import { MAX_ROOM_PLAYERS } from '../../shared/protocol.ts';
import { SupabaseSignaling, LocalSignaling, type Signaling, type RoomSignal, type SignalMsg } from './signaling.ts';
import { type Link, P2PError, dialHost, acceptOffer, startTicker, hasTurn } from './p2p.ts';
import { RelayPump, relayDial } from './relay.ts';
import { getSupabase } from './supabase.ts';

export type ConnState = 'offline' | 'connecting' | 'online' | 'reconnecting';
export type SignalMode = 'supabase' | 'local' | null;

export interface NetStatus {
  /** what the P2P layer is doing right now (shown in the lobby) */
  phase: 'idle' | 'connecting' | 'connected' | 'failed';
  error: string | null;
  hint: string | null;
}

export interface NetHooks {
  identity: () => Omit<Hello, 'password'> | null;
  loadMap: (mapId: string) => Promise<LoadedMap | string>;
  randomMap: () => Promise<LoadedMap | null>;
  onRaceStart?: (mapId: string, players: number) => void;
}

type Res<T = object> = T & { ok: boolean; error?: string };
type Handler = (...a: never[]) => void;

const SELF = '#self';
const LOCAL_FLAG = 'br.p2p';

function wantLocal(): boolean {
  try {
    const q = new URLSearchParams(location.search).get('p2p');
    if (q === 'local') return true;
    return localStorage.getItem(LOCAL_FLAG) === 'local';
  } catch { return false; }
}

/** localStorage br.relay = '1': skip WebRTC and always use the relay (testing / very strict networks) */
function forceRelay(): boolean {
  try { return localStorage.getItem('br.relay') === '1'; } catch { return false; }
}

const RELAY_HINT = 'P2P 직접 연결이 막혀 있어 중계 서버를 거쳐 연결했어요. 조금 늦게 반응할 수 있어요.';
const P2P_BLOCKED = '학교·회사 네트워크나 일부 모바일 데이터에서는 P2P 연결이 막힐 수 있어요. 다른 네트워크를 쓰거나 TURN 서버를 설정해 보세요.';

function describe(e: unknown): { error: string; hint: string | null } {
  if (e instanceof P2PError) {
    if (e.code === 'signal-timeout') return { error: '방장이 응답하지 않아요. 방이 없어졌거나 방장의 연결이 끊겼을 수 있어요.', hint: null };
    if (e.code === 'ice-failed') return { error: '방장 컴퓨터와 P2P 연결을 맺지 못했어요.', hint: hasTurn() ? '설정한 TURN 서버로도 연결되지 않았어요. TURN 주소와 계정을 확인해 주세요.' : P2P_BLOCKED };
    if (e.code === 'timeout') return { error: 'P2P 연결 시간이 초과되었어요.', hint: P2P_BLOCKED };
    return { error: e.message === 'refused' ? '방장이 연결을 거절했어요.' : e.message, hint: null };
  }
  const msg = e instanceof Error ? e.message : String(e);
  if (msg === 'signal-timeout' || msg === 'signal-error') return { error: '중계 서버(Supabase Realtime)에 연결하지 못했어요.', hint: '잠시 후 다시 시도해 주세요.' };
  return { error: msg, hint: null };
}

interface HostSide {
  room: HostRoom;
  sig: RoomSignal;
  links: Map<string, Link>;
  /** relay fallback for members without a direct WebRTC path (created on first use) */
  relay: RelayPump | null;
  /** latest connection attempt per member peer id (a stale WebRTC accept must not replace a newer link) */
  attempt: Map<string, number>;
  stopTicker: () => void;
  publishTimer: ReturnType<typeof setTimeout> | null;
  lastPublish: number;
  pending: RoomSummary | null;
}

class Net {
  state: ConnState = 'offline';
  status: NetStatus = { phase: 'idle', error: null, hint: null };
  /** current room id (member or host) */
  roomId: string | null = null;
  /** this tab hosts the current room */
  isHost = false;
  rooms: RoomSummary[] = [];
  /** serverTime (= host clock) ≈ Date.now() + offset */
  offset = 0;
  rtt = 0;

  private hooks: NetHooks | null = null;
  private sig: Signaling | null = null;
  private listeners = new Set<() => void>();
  private handlers = new Map<string, Set<Handler>>();
  private calls = new Map<number, (v: Res) => void>();
  private callSeq = 0;
  private samples: { off: number; rtt: number }[] = [];
  private syncTimer: ReturnType<typeof setInterval> | null = null;

  private link: Link | null = null; // member → host (WebRTC or relay)
  private roomSig: RoomSignal | null = null; // member's signaling channel
  private host: HostSide | null = null;
  private password = '';
  private lastSnapT = -Infinity;
  private leaving = false;
  private inRace = false;
  private gen = 0; // bumps on every leave/join so stale async work can bail out

  configure(h: NetHooks) { this.hooks = h; }

  // ------------------------------------------------------------ availability / signaling

  /** Which signaling backend is usable (null = 공방 disabled). */
  mode(): SignalMode {
    if (typeof RTCPeerConnection === 'undefined') return null;
    if (wantLocal() && typeof BroadcastChannel !== 'undefined') return 'local';
    try { if (getSupabase()) return 'supabase'; } catch { /* not configured */ }
    return null;
  }

  available(): boolean { return this.mode() !== null; }

  private sigClient: unknown = null;
  private signaling(): Signaling | null {
    const m = this.mode();
    if (m === 'local') {
      if (this.sig?.kind !== 'local') this.sig = new LocalSignaling();
    } else if (m === 'supabase') {
      const sb = getSupabase();
      // Supabase settings may change at runtime (new client): rebuild while not in a room
      if (sb && (this.sig?.kind !== 'supabase' || (this.sigClient !== sb && !this.roomId))) {
        this.sig = new SupabaseSignaling(sb);
        this.sigClient = sb;
      }
    } else if (!this.roomId) this.sig = null;
    return this.sig;
  }

  /** Live room list for the lobby. */
  watchRooms(cb: (rooms: RoomSummary[]) => void): () => void {
    const sig = this.signaling();
    if (!sig) { cb([]); return () => undefined; }
    return sig.watchRooms((r) => { this.rooms = r; cb(r); });
  }

  // ------------------------------------------------------------ state

  private set(s: ConnState) {
    if (this.state === s) return;
    this.state = s;
    this.notify();
  }

  private setStatus(st: Partial<NetStatus>) {
    this.status = { ...this.status, ...st };
    this.notify();
  }

  private notify() { this.listeners.forEach((l) => l()); }

  subscribe(fn: () => void) {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  }

  /** idle state when not in a room */
  private idle() {
    this.set(this.available() ? 'online' : 'offline');
  }

  /** Compatibility with the old socket API (boot calls these). */
  connect(..._args: unknown[]) { this.idle(); }
  disconnect() { void this.leave(); }

  // ------------------------------------------------------------ messaging API (used by UI + online.ts)

  serverNow() { return Date.now() + this.offset; }

  emit(ev: string, ...args: unknown[]) {
    this.out({ e: ev, a: args });
  }

  /** Unreliable extra copy: direct P2P members only (pointless over the relay or to ourselves). */
  emitFast(ev: string, ...args: unknown[]) {
    if (!this.host && this.link && !this.link.relayed) this.link.send({ e: ev, a: args }, true);
  }

  call<T = { ok: boolean; error?: string }>(ev: string, ...args: unknown[]): Promise<T & { ok: boolean; error?: string }> {
    return new Promise((res) => {
      if (!this.link && !this.host) return res({ ok: false, error: '방에 연결되어 있지 않아요.' } as T & Res);
      const c = ++this.callSeq;
      const t = setTimeout(() => { this.calls.delete(c); res({ ok: false, error: '방장 응답이 없어요.' } as T & Res); }, 8000);
      this.calls.set(c, (v) => { clearTimeout(t); res(v as T & Res); });
      this.out({ c, e: ev, a: args });
    });
  }

  on<T = unknown>(ev: string, fn: (...a: T[]) => void) {
    let set = this.handlers.get(ev);
    if (!set) { set = new Set(); this.handlers.set(ev, set); }
    set.add(fn as Handler);
    return () => { set!.delete(fn as Handler); };
  }

  private dispatch(ev: string, args: unknown[]) {
    const set = this.handlers.get(ev);
    if (set) for (const h of [...set]) {
      try { (h as (...a: unknown[]) => void)(...args); } catch (e) { console.error('[net]', ev, e); }
    }
  }

  private out(p: Packet) {
    if (this.host) {
      // loopback into our own HostRoom (async + copied, like the wire)
      const room = this.host.room;
      const copy = JSON.parse(JSON.stringify(p)) as Packet;
      queueMicrotask(() => room.message(SELF, copy));
    } else if (this.link) this.link.send(p);
  }

  /** packet from the host (or our own HostRoom via loopback) */
  private incoming(p: Packet, fast: boolean) {
    if ('r' in p) {
      const f = this.calls.get(p.r);
      this.calls.delete(p.r);
      f?.(p.v as Res);
      return;
    }
    if (!('e' in p)) return;
    const a = Array.isArray(p.a) ? p.a : [];
    switch (p.e) {
      case 'race:snap': {
        const snap = a[0] as Snapshot;
        if (!snap || snap.t <= this.lastSnapT) return; // unordered channel: drop stale snapshots
        this.lastSnapT = snap.t;
        break;
      }
      case 'race:start': this.lastSnapT = -Infinity; this.inRace = true; break;
      case 'race:resume': this.lastSnapT = -Infinity; this.inRace = true; break;
      case 'race:result': this.inRace = false; break;
      case 'room:migrate': void this.onMigrate(a[0] as MigratePayload); return;
      case 'room:closed': this.teardown(); this.idle(); break;
      case 'room:kicked': this.teardown(); this.idle(); break;
      case 'session:replaced': this.teardown(); this.idle(); break;
    }
    void fast;
    this.dispatch(p.e, a);
  }

  // ------------------------------------------------------------ hosting

  private transport(): RoomTransport {
    return {
      send: (peerId, p, fast) => {
        if (peerId === SELF) {
          const copy = JSON.parse(JSON.stringify(p)) as Packet;
          queueMicrotask(() => this.incoming(copy, !!fast));
          return;
        }
        this.host?.links.get(peerId)?.send(p, fast);
      },
      drop: (peerId) => {
        if (peerId === SELF) return;
        const l = this.host?.links.get(peerId);
        this.host?.links.delete(peerId);
        l?.closeSoon('drop');
      },
    };
  }

  private publish(s: RoomSummary | null) {
    const h = this.host;
    const sig = this.sig;
    if (!h || !sig) return;
    if (!s) { sig.unpublishRoom(); return; }
    // presence updates are throttled (free-tier Realtime message quota)
    h.pending = { ...s, hostPeer: sig.peerId };
    if (h.publishTimer) return;
    const wait = Math.max(0, h.lastPublish + 2000 - Date.now());
    h.publishTimer = setTimeout(() => {
      h.publishTimer = null;
      if (this.host !== h || !h.pending) return;
      h.lastPublish = Date.now();
      sig.publishRoom(h.pending);
    }, wait);
  }

  private async startHosting(make: (t: RoomTransport) => HostRoom, password: string): Promise<Res<{ roomId: string }>> {
    const sig = this.signaling();
    const me = this.hooks?.identity();
    if (!sig || !me) return { ok: false, error: '공방을 사용할 수 없어요.', roomId: '' };
    const gen = this.gen;
    const transport = this.transport();
    const room = make(transport);
    let roomSig: RoomSignal;
    try {
      roomSig = await sig.openRoom(room.id, true, (m) => this.onHostSignal(m));
    } catch (e) {
      room.close();
      const d = describe(e);
      this.setStatus({ phase: 'failed', ...d });
      return { ok: false, error: d.error, roomId: '' };
    }
    if (gen !== this.gen) { room.close(); roomSig.close(); return { ok: false, error: '취소되었어요.', roomId: '' }; }
    const h: HostSide = {
      room, sig: roomSig, links: new Map(), relay: null, attempt: new Map(), stopTicker: startTicker(() => room.tick(), 5),
      publishTimer: null, lastPublish: 0, pending: null,
    };
    this.host = h;
    this.isHost = true;
    this.roomId = room.id;
    this.password = password;
    this.offset = 0;
    this.rtt = 0;
    this.set('online');
    this.setStatus({ phase: 'connected', error: null, hint: null });
    room.connect(SELF);
    const r = await this.call<{ roomId: string }>('hello', { ...me, password });
    if (!r.ok) { this.teardown(); this.idle(); return { ...r, roomId: '' }; }
    this.publish(room.summary());
    return { ok: true, roomId: room.id };
  }

  private onHostSignal(m: SignalMsg) {
    const h = this.host;
    if (!h) return;
    if (m.kind === 'rd' || m.kind === 'rbye') { h.relay?.receive(m); return; }
    if (m.kind !== 'offer' && m.kind !== 'relay') return;
    const n = (h.attempt.get(m.from) ?? 0) + 1;
    h.attempt.set(m.from, n);
    const old = h.links.get(m.from);
    if (old) { h.links.delete(m.from); old.close('re-offer'); }
    const install = (link: Link) => {
      if (this.host !== h || h.room.closed || h.attempt.get(m.from) !== n) { link.onClose = () => undefined; link.close('closed'); return; }
      h.links.set(m.from, link);
      link.onClose = () => {
        if (h.links.get(m.from) === link) h.links.delete(m.from);
        h.room.disconnect(m.from);
      };
      h.room.connect(m.from);
      link.onPacket = (p) => h.room.message(m.from, p); // flushes packets that arrived early
    };
    if (m.kind === 'relay') {
      // the member could not reach us over WebRTC: talk through the Supabase channel instead
      if (!h.relay) h.relay = new RelayPump(h.sig, true);
      install(h.relay.add(m.from));
      h.sig.send(m.from, 'relay-ok', {});
      return;
    }
    acceptOffer(h.sig, m).then(install).catch((e) => console.warn('[p2p] accept failed', e));
  }

  private roomHooks() {
    const hk = this.hooks!;
    return {
      loadMap: hk.loadMap,
      randomMap: hk.randomMap,
      onLobby: (s: RoomSummary | null) => this.publish(s),
      onRaceStart: hk.onRaceStart,
      loop: false,
      log: (...a: unknown[]) => console.warn(...a),
    };
  }

  private freshRoomId(): string {
    const taken = new Set((this.sig?.rooms() ?? this.rooms).map((r) => r.id));
    for (let i = 0; i < 50; i++) {
      const id = String(1000 + Math.floor(Math.random() * 9000));
      if (!taken.has(id)) return id;
    }
    return randomId('', 6);
  }

  /** Create a room hosted by this tab. */
  async createRoom(req: CreateRoomReq): Promise<Res<{ roomId: string }>> {
    const me = this.hooks?.identity();
    if (!this.available() || !this.hooks || !me) return { ok: false, error: '공방을 사용할 수 없어요.', roomId: '' };
    await this.leave();
    const gen = ++this.gen;
    this.setStatus({ phase: 'connecting', error: null, hint: null });
    let map: LoadedMap | string | null;
    if (req.mapMode === 'random' && !req.mapId) map = await this.hooks.randomMap();
    else map = await this.hooks.loadMap(req.mapId);
    if (gen !== this.gen) return { ok: false, error: '취소되었어요.', roomId: '' };
    if (!map || typeof map === 'string') {
      this.setStatus({ phase: 'idle' });
      return { ok: false, error: typeof map === 'string' ? map : '플레이할 맵이 없어요.', roomId: '' };
    }
    const loaded = map;
    const password = typeof req.password === 'string' ? req.password.slice(0, 16) : '';
    return this.startHosting((transport) => new HostRoom({
      roomId: this.freshRoomId(), hostId: me.userId, transport, map: loaded,
      req: { name: req.name || `${me.nickname}의 방`, password, maxPlayers: req.maxPlayers, mapMode: req.mapMode },
      ...this.roomHooks(),
    }), password);
  }

  // ------------------------------------------------------------ joining

  /** Join a room hosted by someone else. */
  async joinRoom(roomId: string, password = '', opts: { attempts?: number; silent?: boolean } = {}): Promise<Res<{ roomId: string; needPassword?: boolean }>> {
    const me = this.hooks?.identity();
    const sig = this.signaling();
    if (!sig || !me) return { ok: false, error: '공방을 사용할 수 없어요.', roomId };
    if (this.roomId !== roomId || this.isHost) await this.leave();
    else this.dropLink();
    const gen = ++this.gen;
    this.roomId = roomId;
    this.isHost = false;
    this.password = password;
    this.set(opts.silent ? 'reconnecting' : 'connecting');
    this.setStatus({ phase: 'connecting', error: null, hint: null });
    let lastErr: unknown = null;
    const attempts = opts.attempts ?? 1;
    for (let i = 0; i < attempts; i++) {
      if (gen !== this.gen) return { ok: false, error: '취소되었어요.', roomId };
      if (i > 0) await new Promise((r) => setTimeout(r, 800 + i * 400));
      let roomSig: RoomSignal | null = null;
      try {
        let onSig: (m: SignalMsg) => void = () => undefined;
        roomSig = await sig.openRoom(roomId, false, (m) => onSig(m));
        let link: Link;
        try {
          if (forceRelay()) throw new P2PError('ice-failed', 'relay forced (br.relay=1)');
          link = await dialHost(roomSig, (fn) => { onSig = fn; }, { openTimeoutMs: 9000 });
        } catch (e) {
          // the host answered but no direct path exists (strict NAT, no TURN): fall back to the relay.
          // ('closed' = refused by the host, 'signal-timeout' = host is gone: no point in relaying)
          if (!(e instanceof P2PError) || (e.code !== 'ice-failed' && e.code !== 'timeout') || gen !== this.gen) throw e;
          console.warn('[p2p] direct connection failed (' + e.message + '), using relay');
          link = await relayDial(roomSig, (fn) => { onSig = fn; });
        }
        if (gen !== this.gen) { link.close(); roomSig.close(); return { ok: false, error: '취소되었어요.', roomId }; }
        this.link = link;
        this.roomSig = roomSig;
        link.onPacket = (p, fast) => this.incoming(p, fast);
        link.onClose = (why) => this.onLinkLost(link, why);
        const r = await this.call<{ roomId: string; needPassword?: boolean }>('hello', { ...me, password });
        if (!r.ok) {
          this.teardown();
          this.idle();
          this.setStatus({ phase: 'idle' });
          return { ...r, roomId };
        }
        this.set('online');
        this.setStatus({ phase: 'connected', error: null, hint: link.relayed ? RELAY_HINT : null });
        this.startSync();
        return { ok: true, roomId };
      } catch (e) {
        lastErr = e;
        roomSig?.close();
        if (e instanceof P2PError && e.code === 'closed') break;
      }
    }
    if (gen === this.gen) {
      this.roomId = null;
      this.idle();
      const d = describe(lastErr);
      this.setStatus({ phase: 'failed', ...d });
      return { ok: false, error: d.error, roomId };
    }
    return { ok: false, error: '취소되었어요.', roomId };
  }

  /** Join the fullest open room, or host a new one on a random map. */
  async quickJoin(): Promise<Res<{ roomId: string }>> {
    const me = this.hooks?.identity();
    if (!this.available() || !me) return { ok: false, error: '공방을 사용할 수 없어요.', roomId: '' };
    let list = this.sig?.rooms() ?? [];
    if (!list.length) {
      // not watching yet: listen to presence briefly
      list = await new Promise<RoomSummary[]>((res) => {
        let got: RoomSummary[] = [];
        const off = this.watchRooms((r) => { got = r; });
        setTimeout(() => { off(); res(got); }, 1500);
      });
    }
    const open = list.filter((r) => !r.locked && r.phase === 'waiting' && r.players < r.maxPlayers && r.id !== this.roomId)
      .sort((a, b) => b.players - a.players);
    for (const r of open.slice(0, 3)) {
      const j = await this.joinRoom(r.id);
      if (j.ok) return j;
    }
    const pick = await this.hooks!.randomMap();
    if (!pick) return { ok: false, error: '플레이할 맵이 없어요.', roomId: '' };
    await this.leave();
    ++this.gen;
    return this.startHosting((transport) => new HostRoom({
      roomId: this.freshRoomId(), hostId: me.userId, transport, map: pick,
      req: { name: `${me.nickname}의 빠른 방`, password: '', maxPlayers: MAX_ROOM_PLAYERS, mapMode: 'random' },
      ...this.roomHooks(),
    }), '');
  }

  // ------------------------------------------------------------ leaving / failures

  private dropLink() {
    const l = this.link;
    this.link = null;
    if (l) { l.onClose = () => undefined; l.closeSoon('leave'); }
    this.roomSig?.close();
    this.roomSig = null;
  }

  /** Stop being in a room right now (no goodbye). */
  private teardown() {
    ++this.gen;
    this.stopSync();
    this.dropLink();
    const h = this.host;
    this.host = null;
    if (h) {
      h.stopTicker();
      if (h.publishTimer) clearTimeout(h.publishTimer);
      h.room.close();
      this.sig?.unpublishRoom();
      for (const l of h.links.values()) { l.onClose = () => undefined; l.closeSoon('host-left'); }
      h.sig.close();
    }
    for (const f of this.calls.values()) f({ ok: false, error: '방에서 나왔어요.' });
    this.calls.clear();
    this.roomId = null;
    this.isHost = false;
    this.inRace = false;
    this.offset = 0;
    this.lastSnapT = -Infinity;
  }

  /** Leave the current room politely (hands the room over if we host it). */
  async leave() {
    if (!this.roomId && !this.host && !this.link) { ++this.gen; return; }
    this.leaving = true;
    try {
      if (this.host) this.host.room.handOff(null, false);
      else if (this.link) await Promise.race([this.call('room:leave'), new Promise((r) => setTimeout(r, 600))]);
    } finally {
      this.teardown();
      this.leaving = false;
      this.idle();
      this.setStatus({ phase: 'idle', error: null, hint: null });
    }
  }

  private async onLinkLost(link: Link, why: string) {
    if (this.link !== link || this.leaving) return;
    const roomId = this.roomId;
    const racing = this.inRace;
    this.link = null;
    this.roomSig?.close();
    this.roomSig = null;
    this.stopSync();
    console.warn('[p2p] link to host lost:', why);
    if (!roomId) return;
    // a short blip on either side: try to get back in (seat is held by the host for 30 s)
    const r = await this.joinRoom(roomId, this.password, { attempts: racing ? 1 : 3, silent: true });
    if (r.ok) return;
    if (this.roomId && this.roomId !== roomId) return; // moved on meanwhile
    this.teardown();
    this.idle();
    this.setStatus({ phase: 'idle', error: null, hint: null });
    this.dispatch('room:closed', [{
      reason: racing ? '방장과의 연결이 끊어져 레이스가 종료되었어요.' : '방장과의 연결이 끊어졌어요. 방장이 나갔거나 네트워크가 불안정해요.',
    }]);
  }

  /** room:migrate — the host left or handed over; reconnect to (or become) the new host. */
  private async onMigrate(p: MigratePayload) {
    const me = this.hooks?.identity();
    if (!p || !me) return;
    const roomId = p.state.roomId;
    const password = p.state.password ?? '';
    // drop the old room (as host or member) without a goodbye
    this.teardown();
    if (p.newHostId === me.userId) {
      this.set('reconnecting');
      const map = (await this.hooks!.loadMap(p.state.map.id)) as LoadedMap | string;
      const loaded = typeof map === 'string' ? await this.hooks!.randomMap() : map;
      if (!loaded) {
        this.idle();
        this.dispatch('room:closed', [{ reason: '방장을 넘겨받았지만 맵을 불러오지 못해 방을 닫았어요.' }]);
        return;
      }
      ++this.gen;
      const r = await this.startHosting((transport) => HostRoom.fromMigration(p.state, loaded, { hostId: me.userId, transport, ...this.roomHooks() }), password);
      if (!r.ok) this.dispatch('room:closed', [{ reason: r.error ?? '방장을 넘겨받지 못했어요.' }]);
      return;
    }
    // give the new host a moment to come up, then reconnect (several tries)
    await new Promise((r) => setTimeout(r, 700));
    const r = await this.joinRoom(roomId, password, { attempts: 5, silent: true });
    if (!r.ok && !this.roomId) this.dispatch('room:closed', [{ reason: '새 방장에게 연결하지 못했어요. ' + (r.error ?? '') }]);
  }

  // ------------------------------------------------------------ clock sync with the host

  private startSync() {
    this.stopSync();
    this.samples = [];
    for (let i = 0; i < 5; i++) setTimeout(() => this.ping(), i * 120);
    this.syncTimer = setInterval(() => this.ping(), 2500);
  }

  private stopSync() {
    if (this.syncTimer) clearInterval(this.syncTimer);
    this.syncTimer = null;
  }

  private async ping() {
    if (!this.link || this.host) return;
    const t0 = performance.now();
    const w0 = Date.now();
    const r = await this.call<{ t: number; s: number }>('time:ping', w0);
    if (!r || typeof r.s !== 'number') return;
    const rtt = performance.now() - t0;
    const off = r.s + rtt / 2 - (w0 + rtt);
    this.samples.push({ off, rtt });
    if (this.samples.length > 10) this.samples.shift();
    // offsets from the lowest-latency samples (least queuing noise)
    const best = [...this.samples].sort((a, b) => a.rtt - b.rtt).slice(0, 3);
    this.offset = best.reduce((a, b) => a + b.off, 0) / best.length;
    this.rtt = best[0].rtt;
  }
}

export const net = new Net();
export type { RaceStartPayload, ResumePayload };
