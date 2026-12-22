// Rooms (공방), lobby, chat and the authoritative race simulation.
import crypto from 'node:crypto';
import type { Server, Socket } from 'socket.io';
import { Store } from './store.ts';
import { Level, validateMapData, type MapData, type MapSettings } from '../shared/map.ts';
import {
  spawnState, step, packFlags, TICK_MS, EV_FINISH, EV_JUMP, EV_AIRJUMP, EV_PAD, EV_CHECKPOINT, type PlayerState,
} from '../shared/physics.ts';
import { levelFromXp, type Look } from '../shared/cosmetics.ts';
import { applyRaceResult, applyPlayCounters, type Profile } from '../shared/profile.ts';
import {
  MAX_ROOM_PLAYERS, FINISH_GRACE_SEC, COUNTDOWN_MS, MAX_RACE_SEC, SNAPSHOT_EVERY, RECONNECT_GRACE_MS,
  type RoomSummary, type RoomState, type RoomMember, type ChatMsg, type MapSummary, type RaceStartPayload,
  type Snapshot, type SnapPlayer, type FinishEvent, type RaceResult, type RaceResultRow, type CreateRoomReq,
  type InputCmd, type MapMode, type ResumePayload,
} from '../shared/protocol.ts';

interface Member {
  id: string;
  nickname: string;
  look: Look;
  level: number;
  ready: boolean;
  socketId: string | null;
  leaveTimer: NodeJS.Timeout | null;
  joinedAt: number;
}

interface RacePlayer {
  id: string;
  idx: number;
  nickname: string;
  look: Look;
  state: PlayerState;
  queue: InputCmd[];
  lastSeq: number;
  lastTick: number;
  steps: number;
  events: number;
  finishTick: number | null;
  rank: number | null;
  counters: { jumps: number; pads: number; checkpoints: number };
}

const now = () => Date.now();
const GRACE_TICKS = FINISH_GRACE_SEC * 60;
const MAX_TICKS = MAX_RACE_SEC * 60;

class Race {
  readonly id = 'r-' + crypto.randomBytes(5).toString('base64url');
  readonly level: Level;
  readonly players = new Map<string, RacePlayer>();
  readonly order: RacePlayer[] = [];
  readonly finishes: FinishEvent[] = [];
  endTick: number | null = null;
  lastSnapTick = -1;
  ended = false;
  readonly mapId: string;
  readonly mapName: string;
  readonly settings: MapSettings;
  readonly data: MapData;
  readonly startAt: number;

  constructor(mapId: string, mapName: string, settings: MapSettings, data: MapData, members: Member[]) {
    this.mapId = mapId;
    this.mapName = mapName;
    this.settings = settings;
    this.data = data;
    this.level = new Level(data);
    this.startAt = now() + COUNTDOWN_MS;
    members.forEach((m, idx) => {
      const p: RacePlayer = {
        id: m.id, idx, nickname: m.nickname, look: m.look, state: spawnState(this.level), queue: [],
        lastSeq: 0, lastTick: -1, steps: 0, events: 0, finishTick: null, rank: null,
        counters: { jumps: 0, pads: 0, checkpoints: 0 },
      };
      this.players.set(m.id, p);
      this.order.push(p);
    });
  }

  tickNow(): number {
    return Math.floor((now() - this.startAt) / TICK_MS);
  }

  startPayload(): RaceStartPayload {
    return {
      raceId: this.id, mapId: this.mapId, mapName: this.mapName, settings: this.settings, data: this.data,
      startAt: this.startAt, serverNow: now(),
      players: this.order.map((p) => ({ id: p.id, nickname: p.nickname, look: p.look })),
    };
  }

  pushInputs(userId: string, cmds: unknown) {
    const p = this.players.get(userId);
    if (!p || !Array.isArray(cmds)) return;
    for (const c of cmds.slice(0, 64)) {
      if (!Array.isArray(c) || c.length !== 3) continue;
      const [seq, tick, bits] = c as number[];
      if (!Number.isInteger(seq) || !Number.isInteger(tick) || !Number.isInteger(bits)) continue;
      if (seq <= p.lastSeq) continue;
      const last = p.queue.length ? p.queue[p.queue.length - 1][0] : p.lastSeq;
      if (seq <= last) continue;
      p.queue.push([seq, tick, bits & 7]);
    }
    if (p.queue.length > 240) p.queue.splice(0, p.queue.length - 240);
  }

  /** Advance the authoritative simulation. Returns finish events produced this update. */
  update(serverTick: number): FinishEvent[] {
    const out: FinishEvent[] = [];
    if (serverTick < 0) return out;
    for (const p of this.order) {
      while (p.queue.length) {
        const [seq, tick, bits] = p.queue[0];
        if (tick > serverTick + 2) break; // from the future: wait for real time to catch up
        if (p.steps >= serverTick + 6) break; // speed-hack guard: never more steps than elapsed time
        p.queue.shift();
        const eff = Math.max(p.lastTick, Math.min(serverTick + 2, Math.max(tick, serverTick - 90)));
        p.lastTick = eff;
        p.lastSeq = seq;
        p.steps++;
        const wasFinished = p.state.finished;
        const ev = step(this.level, p.state, bits, eff, this.settings.airJumps);
        p.events |= ev;
        if (ev & (EV_JUMP | EV_AIRJUMP)) p.counters.jumps++;
        if (ev & EV_PAD) p.counters.pads++;
        if (ev & EV_CHECKPOINT) p.counters.checkpoints++;
        if ((ev & EV_FINISH) && !wasFinished && p.finishTick === null) {
          p.finishTick = serverTick;
          p.rank = this.finishes.length + 1;
          if (this.endTick === null) this.endTick = serverTick + GRACE_TICKS;
          const fe: FinishEvent = { userId: p.id, rank: p.rank, ms: Math.round(serverTick * TICK_MS), endTick: this.endTick };
          this.finishes.push(fe);
          out.push(fe);
        }
      }
    }
    return out;
  }

  snapshot(serverTick: number): Snapshot {
    const r2 = (v: number) => Math.round(v * 100) / 100;
    const p: SnapPlayer[] = this.order.map((pl) => {
      const s = pl.state;
      const ev = pl.events;
      pl.events = 0;
      return [pl.idx, r2(s.x), r2(s.y), r2(s.vx), r2(s.vy), packFlags(s), pl.lastSeq, ev];
    });
    return { t: serverTick, p };
  }
}

class Room {
  readonly id: string;
  name: string;
  password: string | null;
  maxPlayers: number;
  mapMode: MapMode;
  map: MapSummary;
  hostId: string;
  readonly members = new Map<string, Member>();
  readonly chat: ChatMsg[] = [];
  readonly banned = new Map<string, number>();
  race: Race | null = null;
  lastResult: RaceResult | null = null;
  chatSeq = 0;

  constructor(id: string, req: CreateRoomReq, map: MapSummary, hostId: string) {
    this.id = id;
    this.name = req.name;
    this.password = req.password || null;
    this.maxPlayers = req.maxPlayers;
    this.mapMode = req.mapMode;
    this.map = map;
    this.hostId = hostId;
  }

  get channel() { return 'room:' + this.id; }

  phase(): RoomState['phase'] {
    if (!this.race) return 'waiting';
    return this.race.tickNow() < 0 ? 'countdown' : 'racing';
  }

  summary(): RoomSummary {
    return {
      id: this.id, name: this.name, locked: !!this.password, phase: this.phase(), players: this.members.size,
      maxPlayers: this.maxPlayers, mapId: this.map.id, mapName: this.mapMode === 'random' ? '랜덤 맵' : this.map.name,
      mapDifficulty: this.map.difficulty, mapTheme: this.map.theme, mapMode: this.mapMode,
      hostName: this.members.get(this.hostId)?.nickname ?? '',
    };
  }

  state(): RoomState {
    const members: RoomMember[] = [...this.members.values()]
      .sort((a, b) => a.joinedAt - b.joinedAt)
      .map((m) => ({
        id: m.id, nickname: m.nickname, look: m.look, level: m.level, ready: m.ready || m.id === this.hostId,
        host: m.id === this.hostId, connected: !!m.socketId, inRace: !!this.race?.players.has(m.id),
      }));
    return {
      id: this.id, name: this.name, locked: !!this.password, phase: this.phase(), maxPlayers: this.maxPlayers,
      mapMode: this.mapMode, map: this.map, members, hostId: this.hostId, lastResult: this.lastResult,
    };
  }
}

export class RoomManager {
  private rooms = new Map<string, Room>();
  private userRoom = new Map<string, string>(); // userId -> roomId
  private userSocket = new Map<string, string>(); // userId -> socket id
  private lobbyDirty = false;
  private loop: NodeJS.Timeout;
  private lobbyTimer: NodeJS.Timeout;
  private roomCounter = 1;
  private readonly io: Server;
  private readonly store: Store;

  constructor(io: Server, store: Store) {
    this.io = io;
    this.store = store;
    this.loop = setInterval(() => this.tick(), 4);
    this.lobbyTimer = setInterval(() => this.flushLobby(), 300);
  }

  stop() {
    clearInterval(this.loop);
    clearInterval(this.lobbyTimer);
  }

  stats() {
    return { rooms: this.rooms.size, online: this.userSocket.size, racing: [...this.rooms.values()].filter((r) => r.race).length };
  }

  // ------------------------------------------------------------ connections

  onConnect(socket: Socket, profile: Profile) {
    const uid = profile.id;
    const prevSid = this.userSocket.get(uid);
    if (prevSid && prevSid !== socket.id) {
      const prev = this.io.sockets.sockets.get(prevSid);
      if (prev) {
        prev.emit('session:replaced');
        prev.data.replaced = true;
        prev.disconnect(true);
      }
    }
    this.userSocket.set(uid, socket.id);

    // Reattach to a room after refresh / network drop.
    const rid = this.userRoom.get(uid);
    const room = rid ? this.rooms.get(rid) : undefined;
    if (room) {
      const m = room.members.get(uid);
      if (m) {
        m.socketId = socket.id;
        if (m.leaveTimer) { clearTimeout(m.leaveTimer); m.leaveTimer = null; }
        socket.join(room.channel);
        socket.emit('room:joined', { roomId: room.id, state: room.state(), chat: room.chat.slice(-40) });
        if (room.race && room.race.players.has(uid) && !room.race.ended) {
          const rp = room.race.players.get(uid)!;
          const resume: ResumePayload = {
            start: room.race.startPayload(),
            self: { state: { ...rp.state }, lastSeq: rp.lastSeq },
            finishes: room.race.finishes,
            endTick: room.race.endTick,
          };
          socket.emit('race:resume', resume);
        }
        this.broadcastRoom(room);
        this.sysChat(room, `${m.nickname} 님이 다시 연결되었습니다.`);
      }
    }

    socket.on('time:ping', (t: number, ack?: (r: { t: number; s: number }) => void) => {
      if (typeof ack === 'function') ack({ t, s: now() });
    });
    socket.on('lobby:subscribe', () => { socket.join('lobby'); socket.emit('lobby:rooms', this.lobbyList()); });
    socket.on('lobby:unsubscribe', () => socket.leave('lobby'));
    socket.on('room:create', (req: CreateRoomReq, ack) => this.safe(ack, () => this.createRoom(socket, uid, req, ack)));
    socket.on('room:join', (req: { roomId: string; password?: string }, ack) => this.safe(ack, () => this.joinRoom(socket, uid, req?.roomId, req?.password, ack)));
    socket.on('room:quick', (ack) => this.safe(ack, () => this.quickJoin(socket, uid, ack)));
    socket.on('room:leave', (ack) => this.safe(ack, () => { this.leaveRoom(uid, 'leave'); ack?.({ ok: true }); }));
    socket.on('room:ready', (ready: boolean, ack) => this.safe(ack, () => this.setReady(uid, !!ready, ack)));
    socket.on('room:setMap', (mapId: string, ack) => this.safe(ack, () => this.setMap(uid, mapId, ack)));
    socket.on('room:settings', (s: Partial<CreateRoomReq>, ack) => this.safe(ack, () => this.updateSettings(uid, s, ack)));
    socket.on('room:chat', (text: string) => this.chat(uid, text));
    socket.on('room:kick', (target: string, ack) => this.safe(ack, () => this.kick(uid, target, ack)));
    socket.on('room:host', (target: string, ack) => this.safe(ack, () => this.transferHost(uid, target, ack)));
    socket.on('room:start', (ack) => this.safe(ack, () => this.startRace(uid, ack)));
    socket.on('race:input', (cmds: InputCmd[]) => {
      const r = this.roomOf(uid);
      if (r?.race && !r.race.ended) r.race.pushInputs(uid, cmds);
    });
    socket.on('profile:refresh', () => this.refreshMember(uid));
    socket.on('disconnect', () => this.onDisconnect(socket, uid));
  }

  private safe(ack: unknown, fn: () => void) {
    try {
      fn();
    } catch (e) {
      console.error('[rooms]', e);
      if (typeof ack === 'function') (ack as (r: object) => void)({ ok: false, error: '서버 오류가 발생했어요.' });
    }
  }

  private onDisconnect(socket: Socket, uid: string) {
    if (this.userSocket.get(uid) === socket.id) this.userSocket.delete(uid);
    if (socket.data.replaced) return; // a newer socket took over
    const room = this.roomOf(uid);
    if (!room) return;
    const m = room.members.get(uid);
    if (!m || m.socketId !== socket.id) return;
    m.socketId = null;
    this.broadcastRoom(room);
    m.leaveTimer = setTimeout(() => {
      if (!m.socketId) this.leaveRoom(uid, 'timeout');
    }, RECONNECT_GRACE_MS);
  }

  /** Keep member look/nickname in sync after shop/profile edits. */
  refreshMember(uid: string, profile?: Profile) {
    const room = this.roomOf(uid);
    if (!room) return;
    const m = room.members.get(uid);
    const p = profile ?? this.store.getProfile(uid);
    if (!m || !p) return;
    m.look = p.look;
    m.nickname = p.nickname;
    m.level = levelFromXp(p.xp).level;
    this.broadcastRoom(room);
  }

  // ------------------------------------------------------------ lobby

  private lobbyList(): RoomSummary[] {
    return [...this.rooms.values()]
      .map((r) => r.summary())
      .sort((a, b) => (a.phase === 'waiting' ? 0 : 1) - (b.phase === 'waiting' ? 0 : 1) || b.players - a.players);
  }

  private markLobby() { this.lobbyDirty = true; }

  private flushLobby() {
    if (!this.lobbyDirty) return;
    this.lobbyDirty = false;
    this.io.to('lobby').emit('lobby:rooms', this.lobbyList());
  }

  // ------------------------------------------------------------ rooms

  private roomOf(uid: string): Room | undefined {
    const rid = this.userRoom.get(uid);
    return rid ? this.rooms.get(rid) : undefined;
  }

  private loadRoomMap(mapId: string, hostId: string): { ok: true; map: MapSummary } | { ok: false; error: string } {
    const m = this.store.getMap(String(mapId ?? ''), hostId);
    if (!m) return { ok: false, error: '맵을 찾을 수 없어요.' };
    const visible = m.authorId === hostId || (m.status === 'published' && m.isPublic);
    if (!visible) return { ok: false, error: '사용할 수 없는 맵이에요.' };
    const v = validateMapData(m.data, true);
    if (!v.ok) return { ok: false, error: '시작 지점과 결승선이 있는 맵만 쓸 수 있어요.' };
    const { data: _d, ...summary } = m;
    void _d;
    return { ok: true, map: summary };
  }

  private createRoom(socket: Socket, uid: string, req: CreateRoomReq, ack: (r: object) => void) {
    const profile = this.store.getProfile(uid);
    if (!profile) return ack({ ok: false, error: '계정을 찾을 수 없어요.' });
    const name = String(req?.name ?? '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 24) || `${profile.nickname}의 방`;
    const password = typeof req?.password === 'string' ? req.password.slice(0, 16) : '';
    const maxPlayers = Math.max(2, Math.min(MAX_ROOM_PLAYERS, Math.round(Number(req?.maxPlayers) || MAX_ROOM_PLAYERS)));
    const mapMode: MapMode = req?.mapMode === 'random' ? 'random' : 'host';
    let map: MapSummary | null = null;
    if (mapMode === 'random' && !req?.mapId) map = this.store.randomPublishedMap();
    else {
      const r = this.loadRoomMap(req?.mapId, uid);
      if (!r.ok) return ack(r);
      map = r.map;
    }
    if (!map) return ack({ ok: false, error: '맵이 없어요.' });
    this.leaveRoom(uid, 'leave');
    const id = String(this.roomCounter++);
    const room = new Room(id, { name, password, maxPlayers, mapMode, mapId: map.id }, map, uid);
    this.rooms.set(id, room);
    this.addMember(socket, room, profile);
    ack({ ok: true, roomId: id });
    this.markLobby();
  }

  private addMember(socket: Socket, room: Room, profile: Profile) {
    const m: Member = {
      id: profile.id, nickname: profile.nickname, look: profile.look, level: levelFromXp(profile.xp).level,
      ready: false, socketId: socket.id, leaveTimer: null, joinedAt: now(),
    };
    room.members.set(m.id, m);
    this.userRoom.set(m.id, room.id);
    socket.join(room.channel);
    socket.leave('lobby');
    socket.emit('room:joined', { roomId: room.id, state: room.state(), chat: room.chat.slice(-40) });
    this.sysChat(room, `${m.nickname} 님이 입장했습니다.`);
    this.broadcastRoom(room);
  }

  private joinRoom(socket: Socket, uid: string, roomId: string, password: string | undefined, ack: (r: object) => void) {
    const room = this.rooms.get(String(roomId));
    if (!room) return ack({ ok: false, error: '방이 없어졌어요.' });
    if (room.members.has(uid)) {
      const m = room.members.get(uid)!;
      m.socketId = socket.id;
      socket.join(room.channel);
      socket.emit('room:joined', { roomId: room.id, state: room.state(), chat: room.chat.slice(-40) });
      return ack({ ok: true, roomId: room.id });
    }
    const ban = room.banned.get(uid);
    if (ban && ban > now()) return ack({ ok: false, error: '이 방에서 강퇴되어 잠시 입장할 수 없어요.' });
    if (room.race) return ack({ ok: false, error: '게임이 진행 중인 방이에요.' });
    if (room.members.size >= room.maxPlayers) return ack({ ok: false, error: '방이 가득 찼어요.' });
    if (room.password && room.password !== String(password ?? '')) return ack({ ok: false, error: '비밀번호가 맞지 않아요.', needPassword: true });
    const profile = this.store.getProfile(uid);
    if (!profile) return ack({ ok: false, error: '계정을 찾을 수 없어요.' });
    this.leaveRoom(uid, 'leave');
    this.addMember(socket, room, profile);
    ack({ ok: true, roomId: room.id });
    this.markLobby();
  }

  private quickJoin(socket: Socket, uid: string, ack: (r: object) => void) {
    const candidates = [...this.rooms.values()]
      .filter((r) => !r.password && !r.race && r.members.size < r.maxPlayers && !r.members.has(uid) && !((r.banned.get(uid) ?? 0) > now()))
      .sort((a, b) => b.members.size - a.members.size);
    if (candidates.length) return this.joinRoom(socket, uid, candidates[0].id, undefined, ack);
    const map = this.store.randomPublishedMap();
    if (!map) return ack({ ok: false, error: '플레이할 맵이 없어요.' });
    const profile = this.store.getProfile(uid);
    this.createRoom(socket, uid, { name: `${profile?.nickname ?? ''}의 빠른 방`, mapId: map.id, maxPlayers: MAX_ROOM_PLAYERS, mapMode: 'host' }, ack);
  }

  leaveRoom(uid: string, reason: 'leave' | 'timeout' | 'kick') {
    const room = this.roomOf(uid);
    if (!room) return;
    const m = room.members.get(uid);
    this.userRoom.delete(uid);
    if (!m) return;
    if (m.leaveTimer) clearTimeout(m.leaveTimer);
    room.members.delete(uid);
    const sid = m.socketId ?? this.userSocket.get(uid);
    const sock = sid ? this.io.sockets.sockets.get(sid) : undefined;
    sock?.leave(room.channel);
    if (reason === 'kick') sock?.emit('room:kicked', { roomId: room.id });
    if (room.members.size === 0) {
      this.rooms.delete(room.id);
      this.markLobby();
      return;
    }
    if (room.hostId === uid) {
      const next = [...room.members.values()].sort((a, b) => (b.socketId ? 1 : 0) - (a.socketId ? 1 : 0) || a.joinedAt - b.joinedAt)[0];
      room.hostId = next.id;
      next.ready = false;
      this.sysChat(room, `${next.nickname} 님이 새 방장이 되었습니다.`);
    }
    const why = reason === 'kick' ? '강퇴되었습니다' : reason === 'timeout' ? '연결이 끊겨 퇴장했습니다' : '퇴장했습니다';
    this.sysChat(room, `${m.nickname} 님이 ${why}.`);
    this.broadcastRoom(room);
    this.markLobby();
  }

  private requireHost(uid: string, ack?: (r: object) => void): Room | null {
    const room = this.roomOf(uid);
    if (!room) { ack?.({ ok: false, error: '방에 있지 않아요.' }); return null; }
    if (room.hostId !== uid) { ack?.({ ok: false, error: '방장만 할 수 있어요.' }); return null; }
    return room;
  }

  private setReady(uid: string, ready: boolean, ack?: (r: object) => void) {
    const room = this.roomOf(uid);
    const m = room?.members.get(uid);
    if (!room || !m) return ack?.({ ok: false, error: '방에 있지 않아요.' });
    if (room.race) return ack?.({ ok: false, error: '게임 중에는 바꿀 수 없어요.' });
    m.ready = ready;
    this.broadcastRoom(room);
    ack?.({ ok: true });
  }

  private setMap(uid: string, mapId: string, ack?: (r: object) => void) {
    const room = this.requireHost(uid, ack);
    if (!room) return;
    if (room.race) return ack?.({ ok: false, error: '게임 중에는 바꿀 수 없어요.' });
    const r = this.loadRoomMap(mapId, uid);
    if (!r.ok) return ack?.(r);
    room.map = r.map;
    room.mapMode = 'host';
    for (const m of room.members.values()) m.ready = false;
    this.sysChat(room, `맵이 「${r.map.name}」(으)로 변경되었습니다.`);
    this.broadcastRoom(room);
    this.markLobby();
    ack?.({ ok: true });
  }

  private updateSettings(uid: string, s: Partial<CreateRoomReq>, ack?: (r: object) => void) {
    const room = this.requireHost(uid, ack);
    if (!room) return;
    if (typeof s?.name === 'string') room.name = s.name.replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 24) || room.name;
    if (typeof s?.password === 'string') room.password = s.password.slice(0, 16) || null;
    if (s?.maxPlayers) room.maxPlayers = Math.max(Math.max(2, room.members.size), Math.min(MAX_ROOM_PLAYERS, Math.round(Number(s.maxPlayers))));
    if (s?.mapMode === 'random' || s?.mapMode === 'host') room.mapMode = s.mapMode;
    this.broadcastRoom(room);
    this.markLobby();
    ack?.({ ok: true });
  }

  private chat(uid: string, text: string) {
    const room = this.roomOf(uid);
    const m = room?.members.get(uid);
    if (!room || !m || typeof text !== 'string') return;
    const clean = text.replace(/[\u0000-\u001f]/g, '').trim().slice(0, 120);
    if (!clean) return;
    const key = 'chat:' + uid;
    const t = now();
    const hist = (this.chatRate.get(key) ?? []).filter((x) => x > t - 5000);
    if (hist.length >= 5) {
      const sid = m.socketId;
      if (sid) this.io.to(sid).emit('room:chat', { id: -1, at: t, from: null, fromId: null, text: '채팅을 너무 빠르게 보내고 있어요.' } satisfies ChatMsg);
      return;
    }
    hist.push(t);
    this.chatRate.set(key, hist);
    this.pushChat(room, { id: ++room.chatSeq, at: t, from: m.nickname, fromId: uid, text: clean });
  }
  private chatRate = new Map<string, number[]>();

  private sysChat(room: Room, text: string) {
    this.pushChat(room, { id: ++room.chatSeq, at: now(), from: null, fromId: null, text });
  }

  private pushChat(room: Room, msg: ChatMsg) {
    room.chat.push(msg);
    if (room.chat.length > 60) room.chat.splice(0, room.chat.length - 60);
    this.io.to(room.channel).emit('room:chat', msg);
  }

  private kick(uid: string, target: string, ack?: (r: object) => void) {
    const room = this.requireHost(uid, ack);
    if (!room) return;
    if (target === uid || !room.members.has(target)) return ack?.({ ok: false, error: '강퇴할 수 없는 대상이에요.' });
    if (room.race) return ack?.({ ok: false, error: '게임 중에는 강퇴할 수 없어요.' });
    room.banned.set(target, now() + 5 * 60_000);
    this.leaveRoom(target, 'kick');
    ack?.({ ok: true });
  }

  private transferHost(uid: string, target: string, ack?: (r: object) => void) {
    const room = this.requireHost(uid, ack);
    if (!room) return;
    const t = room.members.get(target);
    if (!t || !t.socketId) return ack?.({ ok: false, error: '위임할 수 없는 대상이에요.' });
    room.hostId = target;
    t.ready = false;
    const me = room.members.get(uid);
    if (me) me.ready = false;
    this.sysChat(room, `${t.nickname} 님이 새 방장이 되었습니다.`);
    this.broadcastRoom(room);
    this.markLobby();
    ack?.({ ok: true });
  }

  private broadcastRoom(room: Room) {
    this.io.to(room.channel).emit('room:state', room.state());
  }

  // ------------------------------------------------------------ racing

  private startRace(uid: string, ack?: (r: object) => void) {
    const room = this.requireHost(uid, ack);
    if (!room) return;
    if (room.race) return ack?.({ ok: false, error: '이미 게임 중이에요.' });
    const members = [...room.members.values()].filter((m) => m.socketId);
    const notReady = members.filter((m) => m.id !== room.hostId && !m.ready);
    if (notReady.length) return ack?.({ ok: false, error: `준비하지 않은 플레이어가 있어요: ${notReady.map((m) => m.nickname).join(', ')}` });
    if (room.mapMode === 'random') {
      const pick = this.store.randomPublishedMap();
      if (pick) room.map = pick;
    }
    const full = this.store.getMap(room.map.id, room.hostId);
    if (!full) return ack?.({ ok: false, error: '맵을 불러오지 못했어요.' });
    const v = validateMapData(full.data, true);
    if (!v.ok || !v.map) return ack?.({ ok: false, error: '맵 데이터에 문제가 있어요.' });
    const settings: MapSettings = {
      name: full.name, description: full.description, difficulty: full.difficulty, theme: full.theme, bgm: full.bgm, airJumps: full.airJumps,
    };
    members.sort((a, b) => a.joinedAt - b.joinedAt);
    room.race = new Race(full.id, full.name, settings, v.map, members);
    room.lastResult = null;
    this.store.addPlays(full.id, members.length);
    this.io.to(room.channel).emit('race:start', room.race.startPayload());
    this.broadcastRoom(room);
    this.markLobby();
    ack?.({ ok: true });
  }

  private tick() {
    for (const room of this.rooms.values()) {
      const race = room.race;
      if (!race || race.ended) continue;
      const t = race.tickNow();
      if (t < 0) continue;
      if (race.lastSnapTick < 0) this.markLobby(); // countdown → racing
      const fins = race.update(t);
      for (const f of fins) this.io.to(room.channel).emit('race:finish', f);
      if (t - race.lastSnapTick >= SNAPSHOT_EVERY) {
        race.lastSnapTick = t;
        const snap = race.snapshot(t);
        // Each racer also receives its own full state for client-side reconciliation.
        for (const p of race.order) {
          const m = room.members.get(p.id);
          if (!m?.socketId) continue;
          this.io.to(m.socketId).emit('race:snap', snap, { seq: p.lastSeq, s: p.state });
        }
        // Spectating members (joined room but not in this race) still get the public snapshot.
        for (const m of room.members.values()) {
          if (!race.players.has(m.id) && m.socketId) this.io.to(m.socketId).emit('race:snap', snap, null);
        }
      }
      const connectedRacers = race.order.filter((p) => room.members.get(p.id)?.socketId);
      const pending = connectedRacers.filter((p) => p.finishTick === null);
      const allDone = race.finishes.length > 0 && pending.length === 0;
      if ((race.endTick !== null && t >= race.endTick) || allDone || t >= MAX_TICKS || connectedRacers.length === 0) {
        this.endRace(room, t);
      }
    }
  }

  private endRace(room: Room, t: number) {
    const race = room.race!;
    race.ended = true;
    const humans = race.order.length;
    const finishers = race.order.filter((p) => p.finishTick !== null).sort((a, b) => a.rank! - b.rank!);
    const dnf = race.order.filter((p) => p.finishTick === null);
    const rows: RaceResultRow[] = [];
    for (const p of finishers) {
      rows.push({ userId: p.id, nickname: p.nickname, look: p.look, rank: p.rank!, finished: true, ms: Math.round(p.finishTick! * TICK_MS) });
    }
    for (const p of dnf) {
      rows.push({ userId: p.id, nickname: p.nickname, look: p.look, rank: finishers.length + 1, finished: false, ms: null });
    }
    // Persist: map stats, records, profile rewards & mission counters.
    for (const row of rows) {
      const rp = race.players.get(row.userId)!;
      if (row.finished) this.store.recordClear(race.mapId, row.userId, row.ms!, 'race');
      const res = this.store.mutateProfile(row.userId, (p) => {
        applyPlayCounters(p, rp.counters, now());
        return applyRaceResult(p, row.rank, row.finished, humans, now());
      });
      if (res) {
        row.reward = res.result;
        this.refreshMember(row.userId, res.profile);
        const sid = this.userSocket.get(row.userId);
        if (sid) this.io.to(sid).emit('profile:changed');
      }
    }
    const result: RaceResult = { raceId: race.id, mapId: race.mapId, mapName: race.mapName, rows, endedAt: now() };
    room.lastResult = result;
    room.race = null;
    for (const m of room.members.values()) m.ready = false;
    this.io.to(room.channel).emit('race:result', result);
    this.sysChat(room, `레이스 종료! 1위: ${finishers[0]?.nickname ?? '없음'}`);
    this.broadcastRoom(room);
    this.markLobby();
    void t;
  }
}
