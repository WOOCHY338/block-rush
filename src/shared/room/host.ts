// HostRoom: one 공방 room, run inside the host player's browser (or a Node test).
// Transport-agnostic: the P2P layer (or an in-memory test transport) feeds connect/message/disconnect
// and delivers what the room sends. The host itself is a member connected through a loopback peer.
import type { MapData, MapSettings } from '../map.ts';
import type { Look } from '../cosmetics.ts';
import { Race } from './race.ts';
import {
  MAX_ROOM_PLAYERS, MAX_RACE_SEC, SNAPSHOT_EVERY, RECONNECT_GRACE_MS,
  type RoomSummary, type RoomState, type RoomMember, type ChatMsg, type MapSummary, type RaceResult,
  type CreateRoomReq, type MapMode, type ResumePayload, type Packet, type Hello, type MigrateState, type MigratePayload,
} from '../protocol.ts';

export interface RoomTransport {
  /** Deliver a packet to a peer. fast = unreliable/unordered channel (race snapshots). */
  send(peerId: string, p: Packet, fast?: boolean): void;
  /** Close the link to a peer (after pending packets were flushed). */
  drop(peerId: string): void;
}

export interface LoadedMap { map: MapSummary; data: MapData; settings: MapSettings }

export interface HostRoomOptions {
  roomId: string;
  hostId: string;
  req: Pick<CreateRoomReq, 'name' | 'password' | 'maxPlayers' | 'mapMode'>;
  map: LoadedMap;
  transport: RoomTransport;
  /** load + validate a map chosen by the host; return an error string to refuse */
  loadMap: (mapId: string) => Promise<LoadedMap | string>;
  /** random official/published map for 'random' mode */
  randomMap: () => Promise<LoadedMap | null>;
  /** lobby-visible summary changed (null = room closed) */
  onLobby?: (s: RoomSummary | null) => void;
  /** a race started with n players (host bumps the map's play counter) */
  onRaceStart?: (mapId: string, players: number) => void;
  /** room ended (closed, emptied or handed to another host) */
  onClosed?: (why: 'empty' | 'migrated' | 'closed') => void;
  now?: () => number;
  /** draft (슬립스트림) + catch-up in races with 2+ players (default true) */
  draft?: boolean;
  /** drive tick() with an internal setInterval (default true) */
  loop?: boolean;
  log?: (...a: unknown[]) => void;
}

interface Member {
  id: string;
  nickname: string;
  look: Look;
  level: number;
  ready: boolean;
  peer: string | null;
  leaveTimer: ReturnType<typeof setTimeout> | null;
  joinedAt: number;
}

type Reply = (v: unknown) => void;
type Res = { ok: true } & Record<string, unknown> | { ok: false; error: string; needPassword?: boolean };

const MAX_TICKS = MAX_RACE_SEC * 60;
const HELLO_TIMEOUT_MS = 15_000;

const cleanName = (s: unknown, fb: string) => String(s ?? '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 24) || fb;

export class HostRoom {
  readonly id: string;
  name: string;
  password: string | null;
  maxPlayers: number;
  mapMode: MapMode;
  current: LoadedMap;
  hostId: string;
  readonly members = new Map<string, Member>();
  readonly chat: ChatMsg[] = [];
  readonly banned = new Map<string, number>();
  race: Race | null = null;
  lastResult: RaceResult | null = null;
  chatSeq = 0;
  closed = false;
  private readonly o: HostRoomOptions;
  private readonly now: () => number;
  private readonly peerUser = new Map<string, string>();
  private readonly helloTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly chatRate = new Map<string, number[]>();
  private loopTimer: ReturnType<typeof setInterval> | null = null;
  private joinSeq = 0;
  private starting = false;

  constructor(o: HostRoomOptions) {
    this.o = o;
    this.now = o.now ?? Date.now;
    this.id = o.roomId;
    this.hostId = o.hostId;
    this.name = cleanName(o.req.name, '공방');
    this.password = (typeof o.req.password === 'string' ? o.req.password.slice(0, 16) : '') || null;
    this.maxPlayers = Math.max(2, Math.min(MAX_ROOM_PLAYERS, Math.round(Number(o.req.maxPlayers) || MAX_ROOM_PLAYERS)));
    this.mapMode = o.req.mapMode === 'random' ? 'random' : 'host';
    this.current = o.map;
    if (o.loop !== false) this.loopTimer = setInterval(() => this.tick(), 5);
  }

  /** Re-create a waiting room on a new host from the previous host's hand-off state. */
  static fromMigration(st: MigrateState, map: LoadedMap, o: Omit<HostRoomOptions, 'roomId' | 'req' | 'map'>): HostRoom {
    const r = new HostRoom({
      ...o, roomId: st.roomId, map,
      req: { name: st.name, password: st.password ?? '', maxPlayers: st.maxPlayers, mapMode: st.mapMode },
    });
    r.chat.push(...st.chat.slice(-60));
    r.chatSeq = st.chatSeq;
    for (const [k, v] of st.banned) r.banned.set(k, v);
    r.lastResult = st.lastResult;
    // Everyone else gets a reconnect grace period to re-attach to the new host.
    for (const m of st.members) {
      if (m.id === o.hostId) continue;
      const mem: Member = { id: m.id, nickname: m.nickname, look: m.look, level: m.level, ready: false, peer: null, leaveTimer: null, joinedAt: m.joinedAt };
      r.members.set(m.id, mem);
      r.armLeaveTimer(mem);
    }
    r.joinSeq = Math.max(0, ...st.members.map((m) => m.joinedAt)) + 1;
    return r;
  }

  // ------------------------------------------------------------ transport input

  connect(peerId: string) {
    if (this.closed) { this.o.transport.drop(peerId); return; }
    this.helloTimers.set(peerId, setTimeout(() => {
      this.helloTimers.delete(peerId);
      if (!this.peerUser.has(peerId)) this.o.transport.drop(peerId);
    }, HELLO_TIMEOUT_MS));
  }

  disconnect(peerId: string) {
    const t = this.helloTimers.get(peerId);
    if (t) { clearTimeout(t); this.helloTimers.delete(peerId); }
    const uid = this.peerUser.get(peerId);
    this.peerUser.delete(peerId);
    if (!uid || this.closed) return;
    const m = this.members.get(uid);
    if (!m || m.peer !== peerId) return;
    m.peer = null;
    this.broadcastState();
    this.armLeaveTimer(m);
  }

  message(peerId: string, p: Packet) {
    if (this.closed || !p || typeof p !== 'object' || !('e' in p)) return;
    const args = Array.isArray(p.a) ? p.a : [];
    const reply: Reply = 'c' in p && typeof p.c === 'number' ? (v) => this.o.transport.send(peerId, { r: p.c, v }) : () => undefined;
    try {
      this.handle(peerId, p.e, args, reply);
    } catch (e) {
      this.o.log?.('[room]', e);
      reply({ ok: false, error: '방장 쪽에서 오류가 발생했어요.' });
    }
  }

  private handle(peerId: string, ev: string, a: unknown[], reply: Reply) {
    if (ev === 'time:ping') { reply({ t: a[0], s: this.now() }); return; }
    if (ev === 'hello') { reply(this.hello(peerId, a[0] as Hello)); return; }
    const uid = this.peerUser.get(peerId);
    const m = uid ? this.members.get(uid) : undefined;
    if (!uid || !m || m.peer !== peerId) { reply({ ok: false, error: '방에 있지 않아요.' }); return; }
    switch (ev) {
      case 'race:input':
        if (this.race && !this.race.ended) this.race.pushInputs(uid, a[0]);
        return;
      case 'room:chat': this.chatFrom(m, a[0]); return;
      case 'room:profile': this.profile(m, a[0]); return;
      case 'room:leave':
        reply({ ok: true });
        this.leaveMember(uid, 'leave');
        return;
      case 'room:ready': reply(this.setReady(m, !!a[0])); return;
      case 'room:setMap': void this.setMap(uid, String(a[0] ?? '')).then(reply); return;
      case 'room:settings': reply(this.updateSettings(uid, (a[0] ?? {}) as Partial<CreateRoomReq>)); return;
      case 'room:kick': reply(this.kick(uid, String(a[0] ?? ''))); return;
      case 'room:host': reply(this.transferHost(uid, String(a[0] ?? ''))); return;
      case 'room:start': void this.startRace(uid).then(reply); return;
      default: reply({ ok: false, error: '알 수 없는 요청이에요.' });
    }
  }

  // ------------------------------------------------------------ membership

  private hello(peerId: string, h: Hello): Res {
    if (!h || typeof h.userId !== 'string' || !h.userId || h.userId.length > 80) return { ok: false, error: '잘못된 요청이에요.' };
    const t = this.helloTimers.get(peerId);
    if (t) { clearTimeout(t); this.helloTimers.delete(peerId); }
    const uid = h.userId;
    const existing = this.members.get(uid);
    if (existing) {
      // reconnect (refresh, network drop, host migration) or a second tab taking over
      if (existing.peer && existing.peer !== peerId) {
        const old = existing.peer;
        this.peerUser.delete(old);
        this.o.transport.send(old, { e: 'session:replaced', a: [] });
        this.o.transport.drop(old);
      }
      const wasAway = !existing.peer;
      existing.peer = peerId;
      this.applyHello(existing, h);
      if (existing.leaveTimer) { clearTimeout(existing.leaveTimer); existing.leaveTimer = null; }
      this.peerUser.set(peerId, uid);
      this.send(uid, 'room:joined', { roomId: this.id, state: this.state(), chat: this.chat.slice(-40) });
      if (this.race && this.race.players.has(uid) && !this.race.ended) {
        const rp = this.race.players.get(uid)!;
        const resume: ResumePayload = {
          start: this.race.startPayload(),
          self: { state: { ...rp.state }, lastSeq: rp.lastSeq },
          finishes: this.race.finishes,
          endTick: this.race.endTick,
        };
        this.send(uid, 'race:resume', resume);
      }
      if (wasAway && uid !== this.hostId) this.sysChat(`${existing.nickname} 님이 다시 연결되었습니다.`);
      this.broadcastState();
      return { ok: true, roomId: this.id };
    }
    if (uid !== this.hostId) {
      const ban = this.banned.get(uid);
      if (ban && ban > this.now()) return { ok: false, error: '이 방에서 강퇴되어 잠시 입장할 수 없어요.' };
      if (this.race) return { ok: false, error: '게임이 진행 중인 방이에요.' };
      if (this.members.size >= this.maxPlayers) return { ok: false, error: '방이 가득 찼어요.' };
      if (this.password && this.password !== String(h.password ?? '')) return { ok: false, error: '비밀번호가 맞지 않아요.', needPassword: true };
    }
    const m: Member = {
      id: uid, nickname: '', look: h.look, level: 1, ready: false, peer: peerId, leaveTimer: null,
      joinedAt: uid === this.hostId ? 0 : ++this.joinSeq,
    };
    this.applyHello(m, h);
    this.members.set(uid, m);
    this.peerUser.set(peerId, uid);
    this.send(uid, 'room:joined', { roomId: this.id, state: this.state(), chat: this.chat.slice(-40) });
    // (a host taking over a migrated room is not a new arrival)
    if (!(uid === this.hostId && this.chat.length)) this.sysChat(`${m.nickname} 님이 입장했습니다.`);
    this.broadcastState();
    this.lobbyChanged();
    return { ok: true, roomId: this.id };
  }

  private applyHello(m: Member, h: Partial<Hello>) {
    if (typeof h.nickname === 'string') m.nickname = h.nickname.replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 16) || m.nickname || '플레이어';
    if (!m.nickname) m.nickname = '플레이어';
    if (h.look && typeof h.look === 'object') m.look = h.look;
    if (Number.isFinite(h.level)) m.level = Math.max(1, Math.min(999, Math.floor(Number(h.level))));
  }

  private profile(m: Member, h: unknown) {
    if (!h || typeof h !== 'object') return;
    this.applyHello(m, h as Partial<Hello>);
    this.broadcastState();
  }

  private armLeaveTimer(m: Member) {
    if (m.leaveTimer) clearTimeout(m.leaveTimer);
    m.leaveTimer = setTimeout(() => {
      m.leaveTimer = null;
      if (!m.peer && this.members.get(m.id) === m) this.leaveMember(m.id, 'timeout');
    }, RECONNECT_GRACE_MS);
  }

  leaveMember(uid: string, reason: 'leave' | 'timeout' | 'kick') {
    const m = this.members.get(uid);
    if (!m || this.closed) return;
    if (uid === this.hostId) { this.handOff(null, false); return; }
    if (m.leaveTimer) clearTimeout(m.leaveTimer);
    this.members.delete(uid);
    const peer = m.peer;
    if (peer) {
      this.peerUser.delete(peer);
      if (reason === 'kick') this.o.transport.send(peer, { e: 'room:kicked', a: [{ roomId: this.id }] });
      setTimeout(() => this.o.transport.drop(peer), 300);
    }
    const why = reason === 'kick' ? '강퇴되었습니다' : reason === 'timeout' ? '연결이 끊겨 퇴장했습니다' : '퇴장했습니다';
    this.sysChat(`${m.nickname} 님이 ${why}.`);
    this.broadcastState();
    this.lobbyChanged();
  }

  // ------------------------------------------------------------ host hand-off

  migrateState(excludeId?: string): MigrateState {
    return {
      roomId: this.id, name: this.name, password: this.password, maxPlayers: this.maxPlayers, mapMode: this.mapMode,
      map: this.current.map, chat: this.chat.slice(-40), chatSeq: this.chatSeq, banned: [...this.banned.entries()],
      lastResult: this.lastResult,
      members: [...this.members.values()].filter((m) => m.id !== excludeId)
        .map((m) => ({ id: m.id, nickname: m.nickname, look: m.look, level: m.level, joinedAt: m.joinedAt })),
    };
  }

  /**
   * The host leaves (stay=false) or hands hosting to another member (stay=true).
   * Waiting room: everyone gets room:migrate and reconnects to the new host.
   * Racing / nobody left: the room closes for everyone.
   * Returns the new host's id, or null when the room was closed.
   */
  handOff(target: string | null, stay: boolean): string | null {
    if (this.closed) return null;
    const others = [...this.members.values()].filter((m) => m.id !== this.hostId && m.peer);
    if (this.race && !this.race.ended) {
      this.broadcastExceptHost('room:closed', { reason: stay ? '방장이 바뀌어 레이스가 종료되었어요.' : '방장이 나가서 레이스가 종료되었어요.' });
      this.close('closed');
      return null;
    }
    const next = target ? others.find((m) => m.id === target) : others.sort((a, b) => a.joinedAt - b.joinedAt)[0];
    if (!next) {
      this.broadcastExceptHost('room:closed', { reason: '방장이 방을 닫았어요.' });
      this.close(this.members.size <= 1 ? 'empty' : 'closed');
      return null;
    }
    const me = this.members.get(this.hostId);
    if (stay) this.sysChat(`${next.nickname} 님이 새 방장이 되었습니다.`);
    else this.sysChat(`${me?.nickname ?? '방장'} 님이 퇴장했습니다. ${next.nickname} 님이 새 방장이 되었습니다.`);
    const payload: MigratePayload = { newHostId: next.id, state: this.migrateState(stay ? undefined : this.hostId) };
    for (const m of this.members.values()) {
      if (!m.peer) continue;
      if (m.id === this.hostId && !stay) continue;
      this.o.transport.send(m.peer, { e: 'room:migrate', a: [payload] });
    }
    this.close('migrated');
    return next.id;
  }

  /** Stop timers. Links are left to the caller (it flushes and closes them). */
  close(why: 'empty' | 'migrated' | 'closed' = 'closed') {
    if (this.closed) return;
    this.closed = true;
    if (this.loopTimer) clearInterval(this.loopTimer);
    this.loopTimer = null;
    for (const t of this.helloTimers.values()) clearTimeout(t);
    for (const m of this.members.values()) if (m.leaveTimer) clearTimeout(m.leaveTimer);
    if (this.race) this.race.ended = true;
    this.o.onLobby?.(null);
    this.o.onClosed?.(why);
  }

  // ------------------------------------------------------------ views

  phase(): RoomState['phase'] {
    if (!this.race) return 'waiting';
    return this.race.tickNow() < 0 ? 'countdown' : 'racing';
  }

  summary(): RoomSummary {
    const map = this.current.map;
    return {
      id: this.id, name: this.name, locked: !!this.password, phase: this.phase(), players: this.members.size,
      maxPlayers: this.maxPlayers, mapId: map.id, mapName: this.mapMode === 'random' ? '랜덤 맵' : map.name,
      mapDifficulty: map.difficulty, mapTheme: map.theme, mapMode: this.mapMode,
      hostName: this.members.get(this.hostId)?.nickname ?? '', at: this.now(),
    };
  }

  state(): RoomState {
    const members: RoomMember[] = [...this.members.values()]
      .sort((a, b) => a.joinedAt - b.joinedAt)
      .map((m) => ({
        id: m.id, nickname: m.nickname, look: m.look, level: m.level, ready: m.ready || m.id === this.hostId,
        host: m.id === this.hostId, connected: !!m.peer, inRace: !!this.race?.players.has(m.id),
      }));
    return {
      id: this.id, name: this.name, locked: !!this.password, phase: this.phase(), maxPlayers: this.maxPlayers,
      mapMode: this.mapMode, map: this.current.map, members, hostId: this.hostId, lastResult: this.lastResult,
    };
  }

  private lobbyChanged() {
    if (!this.closed) this.o.onLobby?.(this.summary());
  }

  // ------------------------------------------------------------ sending

  private send(uid: string, ev: string, ...a: unknown[]) {
    const peer = this.members.get(uid)?.peer;
    if (peer) this.o.transport.send(peer, { e: ev, a });
  }

  private broadcast(ev: string, ...a: unknown[]) {
    for (const m of this.members.values()) if (m.peer) this.o.transport.send(m.peer, { e: ev, a });
  }

  private broadcastExceptHost(ev: string, ...a: unknown[]) {
    for (const m of this.members.values()) if (m.peer && m.id !== this.hostId) this.o.transport.send(m.peer, { e: ev, a });
  }

  private broadcastState() {
    if (!this.closed) this.broadcast('room:state', this.state());
  }

  // ------------------------------------------------------------ commands

  private requireHost(uid: string): Res | null {
    if (uid !== this.hostId) return { ok: false, error: '방장만 할 수 있어요.' };
    return null;
  }

  private setReady(m: Member, ready: boolean): Res {
    if (this.race) return { ok: false, error: '게임 중에는 바꿀 수 없어요.' };
    m.ready = ready;
    this.broadcastState();
    return { ok: true };
  }

  private async setMap(uid: string, mapId: string): Promise<Res> {
    const deny = this.requireHost(uid);
    if (deny) return deny;
    if (this.race) return { ok: false, error: '게임 중에는 바꿀 수 없어요.' };
    const r = await this.o.loadMap(mapId);
    if (typeof r === 'string') return { ok: false, error: r };
    if (this.race || this.closed) return { ok: false, error: '게임 중에는 바꿀 수 없어요.' };
    this.current = r;
    this.mapMode = 'host';
    for (const m of this.members.values()) m.ready = false;
    this.sysChat(`맵이 「${r.map.name}」(으)로 변경되었습니다.`);
    this.broadcastState();
    this.lobbyChanged();
    return { ok: true };
  }

  private updateSettings(uid: string, s: Partial<CreateRoomReq>): Res {
    const deny = this.requireHost(uid);
    if (deny) return deny;
    if (typeof s?.name === 'string') this.name = cleanName(s.name, this.name);
    if (typeof s?.password === 'string') this.password = s.password.slice(0, 16) || null;
    if (s?.maxPlayers) this.maxPlayers = Math.max(Math.max(2, this.members.size), Math.min(MAX_ROOM_PLAYERS, Math.round(Number(s.maxPlayers))));
    if (s?.mapMode === 'random' || s?.mapMode === 'host') this.mapMode = s.mapMode;
    this.broadcastState();
    this.lobbyChanged();
    return { ok: true };
  }

  private chatFrom(m: Member, text: unknown) {
    if (typeof text !== 'string') return;
    const clean = text.replace(/[\u0000-\u001f]/g, '').trim().slice(0, 120);
    if (!clean) return;
    const t = this.now();
    const hist = (this.chatRate.get(m.id) ?? []).filter((x) => x > t - 5000);
    if (hist.length >= 5) {
      this.send(m.id, 'room:chat', { id: -1, at: t, from: null, fromId: null, text: '채팅을 너무 빠르게 보내고 있어요.' } satisfies ChatMsg);
      return;
    }
    hist.push(t);
    this.chatRate.set(m.id, hist);
    this.pushChat({ id: ++this.chatSeq, at: t, from: m.nickname, fromId: m.id, text: clean });
  }

  sysChat(text: string) {
    this.pushChat({ id: ++this.chatSeq, at: this.now(), from: null, fromId: null, text });
  }

  private pushChat(msg: ChatMsg) {
    this.chat.push(msg);
    if (this.chat.length > 60) this.chat.splice(0, this.chat.length - 60);
    this.broadcast('room:chat', msg);
  }

  private kick(uid: string, target: string): Res {
    const deny = this.requireHost(uid);
    if (deny) return deny;
    if (target === uid || !this.members.has(target)) return { ok: false, error: '강퇴할 수 없는 대상이에요.' };
    if (this.race) return { ok: false, error: '게임 중에는 강퇴할 수 없어요.' };
    this.banned.set(target, this.now() + 5 * 60_000);
    this.leaveMember(target, 'kick');
    return { ok: true };
  }

  private transferHost(uid: string, target: string): Res {
    const deny = this.requireHost(uid);
    if (deny) return deny;
    if (this.race) return { ok: false, error: '게임 중에는 위임할 수 없어요.' };
    const t = this.members.get(target);
    if (!t || !t.peer || target === uid) return { ok: false, error: '위임할 수 없는 대상이에요.' };
    // reply first, then hand off (the hand-off closes this room)
    setTimeout(() => this.handOff(target, true), 0);
    return { ok: true };
  }

  // ------------------------------------------------------------ racing

  private async startRace(uid: string): Promise<Res> {
    const deny = this.requireHost(uid);
    if (deny) return deny;
    if (this.race || this.starting) return { ok: false, error: '이미 게임 중이에요.' };
    const members = [...this.members.values()].filter((m) => m.peer);
    const notReady = members.filter((m) => m.id !== this.hostId && !m.ready);
    if (notReady.length) return { ok: false, error: `준비하지 않은 플레이어가 있어요: ${notReady.map((m) => m.nickname).join(', ')}` };
    this.starting = true;
    try {
      if (this.mapMode === 'random') {
        const pick = await this.o.randomMap();
        if (pick) this.current = pick;
      }
    } finally {
      this.starting = false;
    }
    if (this.closed || this.race) return { ok: false, error: '방이 닫혔어요.' };
    const cur = this.current;
    const racers = [...this.members.values()].filter((m) => m.peer).sort((a, b) => a.joinedAt - b.joinedAt);
    this.race = new Race(cur.map.id, cur.map.name, cur.settings, cur.data, racers, this.now, { draft: this.o.draft });
    this.lastResult = null;
    this.o.onRaceStart?.(cur.map.id, racers.length);
    this.broadcast('race:start', this.race.startPayload());
    this.broadcastState();
    this.lobbyChanged();
    return { ok: true };
  }

  /** Advance the race; called every few ms. */
  tick() {
    const race = this.race;
    if (!race || race.ended || this.closed) return;
    const t = race.tickNow();
    if (t < 0) return;
    if (race.lastSnapTick < 0) this.lobbyChanged(); // countdown → racing
    const fins = race.update(t);
    for (const f of fins) this.broadcast('race:finish', f);
    if (t - race.lastSnapTick >= SNAPSHOT_EVERY) {
      race.lastSnapTick = t;
      const snap = race.snapshot(t);
      for (const m of this.members.values()) {
        if (!m.peer) continue;
        const rp = race.players.get(m.id);
        // each racer also receives its own full state for client-side reconciliation
        this.o.transport.send(m.peer, { e: 'race:snap', a: [snap, rp ? { seq: rp.lastSeq, s: rp.state } : null] }, true);
      }
    }
    const connectedRacers = race.order.filter((p) => this.members.get(p.id)?.peer);
    const pending = connectedRacers.filter((p) => p.finishTick === null);
    const allDone = race.finishes.length > 0 && pending.length === 0;
    if ((race.endTick !== null && t >= race.endTick) || allDone || t >= MAX_TICKS || connectedRacers.length === 0) {
      this.endRace();
    }
  }

  private endRace() {
    const race = this.race!;
    race.ended = true;
    const rows = race.rows();
    const result: RaceResult = { raceId: race.id, mapId: race.mapId, mapName: race.mapName, rows, endedAt: this.now() };
    this.lastResult = result;
    this.race = null;
    for (const m of this.members.values()) m.ready = false;
    this.broadcast('race:result', result);
    this.sysChat(`레이스 종료! 1위: ${rows.find((r) => r.finished)?.nickname ?? '없음'}`);
    this.broadcastState();
    this.lobbyChanged();
  }
}
