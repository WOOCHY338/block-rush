// Signaling for P2P rooms. Only two things go through it:
//  1) the lobby room list: each host publishes its RoomSummary as *presence* (no database writes),
//  2) WebRTC offer/answer exchange for one room, addressed by peer id ('host' = whoever hosts the room).
// Implementations: Supabase Realtime (production) and BroadcastChannel (same-browser tabs, for dev/tests).
import type { SupabaseClient, RealtimeChannel } from '@supabase/supabase-js';
import type { RoomSummary } from '../../shared/protocol.ts';

/** relay / relay-ok / rd / rbye: the Supabase relay fallback when no direct WebRTC path exists (see relay.ts) */
export type SignalKind = 'offer' | 'answer' | 'ice' | 'bye' | 'relay' | 'relay-ok' | 'rd' | 'rbye';
export interface SignalMsg { from: string; to: string; kind: SignalKind; data: unknown }

export interface RoomSignal {
  /** this tab's peer id on the channel */
  readonly peerId: string;
  /** send to a peer id, or to 'host', or to '*' (every member; used by the host's relay) */
  send(to: string, kind: SignalKind, data: unknown): void;
  close(): void;
}

export interface Signaling {
  readonly kind: 'supabase' | 'local';
  /** random id of this browser tab for this session (not the user id) */
  readonly peerId: string;
  /** live room list (presence); returns an unsubscribe function */
  watchRooms(cb: (rooms: RoomSummary[]) => void): () => void;
  /** current list (may be empty when nobody watches) */
  rooms(): RoomSummary[];
  /** publish / update this tab's hosted room (one per tab) */
  publishRoom(s: RoomSummary): void;
  unpublishRoom(): void;
  /** join a room's signaling channel; asHost also receives messages addressed to 'host' */
  openRoom(roomId: string, asHost: boolean, onSignal: (m: SignalMsg) => void): Promise<RoomSignal>;
}

const randomPeer = () => 'p' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

/** Newest entry per room id (two hosts may briefly publish one room during host migration). */
export function dedupeRooms(list: RoomSummary[]): RoomSummary[] {
  const by = new Map<string, RoomSummary>();
  for (const r of list) {
    if (!r || typeof r.id !== 'string') continue;
    const prev = by.get(r.id);
    if (!prev || (r.at ?? 0) > (prev.at ?? 0)) by.set(r.id, r);
  }
  return [...by.values()].sort((a, b) => (a.phase === 'waiting' ? 0 : 1) - (b.phase === 'waiting' ? 0 : 1) || b.players - a.players || a.id.localeCompare(b.id));
}

// ---------------------------------------------------------------------------- Supabase Realtime

const LOBBY = 'br-lobby';

export class SupabaseSignaling implements Signaling {
  readonly kind = 'supabase' as const;
  readonly peerId = randomPeer();
  private sb: SupabaseClient;
  private lobby: RealtimeChannel | null = null;
  private lobbyPresence = false;
  private subscribed = false;
  private watchers = new Set<(r: RoomSummary[]) => void>();
  private mine: RoomSummary | null = null;
  private list: RoomSummary[] = [];

  constructor(sb: SupabaseClient) { this.sb = sb; }

  rooms() { return this.list; }

  /** One lobby channel per tab. Presence *receiving* is only enabled while someone watches the list,
   *  so a host sitting in its room does not get every other room's updates (free-tier message quota). */
  private chain: Promise<void> = Promise.resolve();
  private ensureLobby() {
    // serialized: a channel with the same topic must be fully removed before it is re-created
    this.chain = this.chain.then(() => this.ensureLobbyNow()).catch(() => undefined);
  }

  private async ensureLobbyNow() {
    const want = this.watchers.size > 0;
    if (!want && !this.mine) { await this.dropLobby(); return; }
    if (this.lobby && this.lobbyPresence === want) return;
    await this.dropLobby();
    const ch = this.sb.channel(LOBBY, { config: { presence: { key: this.peerId, enabled: want } } });
    this.lobby = ch;
    this.lobbyPresence = want;
    if (want) ch.on('presence', { event: 'sync' }, () => this.sync());
    ch.subscribe((status) => {
      if (this.lobby !== ch) return;
      this.subscribed = status === 'SUBSCRIBED';
      if (this.subscribed && this.mine) void ch.track(this.mine as unknown as Record<string, unknown>);
    });
  }

  private async dropLobby() {
    if (!this.lobby) return;
    const ch = this.lobby;
    this.lobby = null;
    this.subscribed = false;
    await this.sb.removeChannel(ch);
  }

  private sync() {
    const st = this.lobby?.presenceState<RoomSummary & Record<string, unknown>>() ?? {};
    const all: RoomSummary[] = [];
    for (const metas of Object.values(st)) {
      const last = metas[metas.length - 1];
      if (last && typeof last.id === 'string') all.push(last as unknown as RoomSummary);
    }
    this.list = dedupeRooms(all);
    this.watchers.forEach((w) => w(this.list));
  }

  watchRooms(cb: (r: RoomSummary[]) => void) {
    this.watchers.add(cb);
    this.ensureLobby();
    cb(this.list);
    return () => {
      this.watchers.delete(cb);
      // keep the channel briefly so flipping between screens does not churn connections
      setTimeout(() => { if (!this.watchers.size) this.ensureLobby(); }, 1500);
    };
  }

  publishRoom(s: RoomSummary) {
    this.mine = s;
    this.ensureLobby();
    if (this.lobby && this.subscribed) void this.lobby.track(s as unknown as Record<string, unknown>);
  }

  unpublishRoom() {
    if (!this.mine) return;
    this.mine = null;
    if (this.lobby && this.subscribed) void this.lobby.untrack();
    if (!this.watchers.size) setTimeout(() => this.ensureLobby(), 300);
  }

  private closing = new Map<string, Promise<unknown>>();

  async openRoom(roomId: string, asHost: boolean, onSignal: (m: SignalMsg) => void): Promise<RoomSignal> {
    const topic = 'br-room-' + roomId;
    await this.closing.get(topic);
    const remove = (ch: RealtimeChannel) => {
      const p = this.sb.removeChannel(ch).catch(() => undefined);
      this.closing.set(topic, p);
      void p.then(() => { if (this.closing.get(topic) === p) this.closing.delete(topic); });
    };
    return new Promise((resolve, reject) => {
      const ch = this.sb.channel(topic, { config: { broadcast: { self: false, ack: false } } });
      ch.on('broadcast', { event: 'sig' }, ({ payload }) => {
        const m = payload as SignalMsg;
        if (!m || m.from === this.peerId) return;
        if (m.to === this.peerId || (asHost ? m.to === 'host' : m.to === '*')) onSignal(m);
      });
      let done = false;
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        remove(ch);
        reject(new Error('signal-timeout'));
      }, 10_000);
      ch.subscribe((status) => {
        if (done) return;
        if (status === 'SUBSCRIBED') {
          done = true;
          clearTimeout(timer);
          resolve({
            peerId: this.peerId,
            send: (to, kind, data) => { void ch.send({ type: 'broadcast', event: 'sig', payload: { from: this.peerId, to, kind, data } satisfies SignalMsg }); },
            close: () => remove(ch),
          });
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
          done = true;
          clearTimeout(timer);
          remove(ch);
          reject(new Error('signal-error'));
        }
      });
    });
  }
}

// ---------------------------------------------------------------------------- BroadcastChannel (same browser)

type LobbyMsg = { t: 'room'; peer: string; s: RoomSummary } | { t: 'gone'; peer: string } | { t: 'query' };

export class LocalSignaling implements Signaling {
  readonly kind = 'local' as const;
  readonly peerId = randomPeer();
  private bc = new BroadcastChannel('br-p2p-lobby');
  private seen = new Map<string, { s: RoomSummary; at: number }>();
  private watchers = new Set<(r: RoomSummary[]) => void>();
  private mine: RoomSummary | null = null;
  private list: RoomSummary[] = [];

  constructor() {
    this.bc.onmessage = (e: MessageEvent<LobbyMsg>) => {
      const m = e.data;
      if (m.t === 'query') { if (this.mine) this.announce(); return; }
      if (m.t === 'room') this.seen.set(m.peer, { s: m.s, at: Date.now() });
      else this.seen.delete(m.peer);
      this.recompute();
    };
    setInterval(() => {
      if (this.mine) this.announce();
      const cut = Date.now() - 4000;
      let changed = false;
      for (const [k, v] of this.seen) if (v.at < cut) { this.seen.delete(k); changed = true; }
      if (changed) this.recompute();
    }, 1500);
    window.addEventListener('pagehide', () => { if (this.mine) this.bc.postMessage({ t: 'gone', peer: this.peerId } satisfies LobbyMsg); });
  }

  private announce() {
    if (this.mine) this.bc.postMessage({ t: 'room', peer: this.peerId, s: { ...this.mine, at: this.mine.at ?? Date.now() } } satisfies LobbyMsg);
  }

  private recompute() {
    const all = [...this.seen.values()].map((v) => v.s);
    if (this.mine) all.push(this.mine);
    this.list = dedupeRooms(all);
    this.watchers.forEach((w) => w(this.list));
  }

  rooms() { return this.list; }

  watchRooms(cb: (r: RoomSummary[]) => void) {
    this.watchers.add(cb);
    this.bc.postMessage({ t: 'query' } satisfies LobbyMsg);
    this.recompute();
    return () => { this.watchers.delete(cb); };
  }

  publishRoom(s: RoomSummary) {
    this.mine = s;
    this.announce();
    this.recompute();
  }

  unpublishRoom() {
    if (!this.mine) return;
    this.mine = null;
    this.bc.postMessage({ t: 'gone', peer: this.peerId } satisfies LobbyMsg);
    this.recompute();
  }

  async openRoom(roomId: string, asHost: boolean, onSignal: (m: SignalMsg) => void): Promise<RoomSignal> {
    const bc = new BroadcastChannel('br-p2p-room-' + roomId);
    bc.onmessage = (e: MessageEvent<SignalMsg>) => {
      const m = e.data;
      if (!m || m.from === this.peerId) return;
      if (m.to === this.peerId || (asHost ? m.to === 'host' : m.to === '*')) onSignal(m);
    };
    return {
      peerId: this.peerId,
      send: (to, kind, data) => bc.postMessage({ from: this.peerId, to, kind, data } satisfies SignalMsg),
      close: () => bc.close(),
    };
  }
}
