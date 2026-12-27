// HostRoom (the P2P room host's authoritative room + race) driven through an in-memory transport.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HostRoom, type LoadedMap, type RoomTransport } from '../src/shared/room/host.ts';
import { OFFICIAL_MAPS } from '../src/shared/officialMaps.ts';
import { Level, defaultSettings } from '../src/shared/map.ts';
import { solve } from '../src/shared/solver.ts';
import { TICK_MS } from '../src/shared/physics.ts';
import { defaultLook } from '../src/shared/cosmetics.ts';
import type {
  Packet, RaceStartPayload, RaceResult, FinishEvent, RoomState, MigratePayload, ResumePayload, MapSummary,
} from '../src/shared/protocol.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function loaded(id: string): LoadedMap {
  const m = OFFICIAL_MAPS.find((x) => x.id === id)!;
  const settings = { ...defaultSettings(), ...m.settings };
  const map: MapSummary = {
    ...settings, id: m.id, authorId: 'official', authorName: 'BLOCK RUSH', status: 'published', isPublic: true, official: true,
    plays: 0, likes: 0, clears: 0, avgClearMs: null, bestMs: null, w: m.data.w, h: m.data.h, thumbnail: null, createdAt: 0, updatedAt: 0,
  };
  return { map, data: m.data, settings };
}

/** One simulated player: a peer link to the room plus an event log. */
class Client {
  readonly userId: string;
  readonly nick: string;
  peer = '';
  room: HostRoom | null = null;
  closed = false;
  private seq = 0;
  private calls = new Map<number, (v: any) => void>();
  private handlers = new Map<string, ((...a: any[]) => void)[]>();
  readonly log: { e: string; a: unknown[] }[] = [];
  constructor(userId: string, nick: string) { this.userId = userId; this.nick = nick; }
  receive(p: Packet) {
    if ('r' in p) { const f = this.calls.get(p.r); this.calls.delete(p.r); f?.(p.v); return; }
    this.log.push(p);
    for (const h of this.handlers.get(p.e) ?? []) h(...p.a);
  }
  on(e: string, fn: (...a: any[]) => void) { this.handlers.set(e, [...(this.handlers.get(e) ?? []), fn]); }
  once<T>(e: string, ms = 30_000): Promise<T> {
    return new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error(`${this.nick}: timeout waiting ${e}`)), ms);
      const fn = (v: T) => { clearTimeout(t); this.handlers.set(e, (this.handlers.get(e) ?? []).filter((x) => x !== fn)); res(v); };
      this.on(e, fn);
    });
  }
  call(e: string, ...a: unknown[]): Promise<any> {
    const c = ++this.seq;
    return new Promise((res) => { this.calls.set(c, res); this.room!.message(this.peer, JSON.parse(JSON.stringify({ c, e, a }))); });
  }
  emit(e: string, ...a: unknown[]) { this.room!.message(this.peer, JSON.parse(JSON.stringify({ e, a }))); }
  last<T>(e: string): T | undefined { for (let i = this.log.length - 1; i >= 0; i--) if (this.log[i].e === e) return this.log[i].a[0] as T; return undefined; }
}

/** In-memory "network": async, JSON-serialized delivery like the real data channel. */
class MemNet implements RoomTransport {
  private peers = new Map<string, Client>();
  private n = 0;
  room: HostRoom | null = null;
  send(peerId: string, p: Packet) {
    const c = this.peers.get(peerId);
    if (!c || c.closed) return;
    const copy = JSON.parse(JSON.stringify(p)) as Packet;
    setImmediate(() => { if (!c.closed && c.peer === peerId) c.receive(copy); });
  }
  drop(peerId: string) {
    const c = this.peers.get(peerId);
    this.peers.delete(peerId);
    this.room?.disconnect(peerId);
    // like a data channel: packets already queued are flushed before the link closes
    setImmediate(() => setImmediate(() => { if (c && c.peer === peerId) c.closed = true; }));
  }
  /** open a link and say hello */
  async join(c: Client, password?: string) {
    const peer = 'p' + ++this.n;
    c.peer = peer;
    c.closed = false;
    c.room = this.room;
    this.peers.set(peer, c);
    this.room!.connect(peer);
    return c.call('hello', { userId: c.userId, nickname: c.nick, look: defaultLook(1), level: 3, password });
  }
  /** link drops without a goodbye */
  cut(c: Client) {
    this.peers.delete(c.peer);
    c.closed = true;
    this.room!.disconnect(c.peer);
  }
}

function makeRoom(net: MemNet, hostId: string, password = '', extra: Partial<ConstructorParameters<typeof HostRoom>[0]> = {}) {
  const lobby: unknown[] = [];
  const plays: number[] = [];
  const room = new HostRoom({
    roomId: '1234', hostId, transport: net,
    req: { name: '테스트 방', password, maxPlayers: 8, mapMode: 'host' },
    map: loaded('off-brawl-8'),
    loadMap: async (id) => (OFFICIAL_MAPS.some((m) => m.id === id) ? loaded(id) : '맵을 찾을 수 없어요.'),
    randomMap: async () => loaded('off-first-dash'),
    onLobby: (s) => lobby.push(s),
    onRaceStart: (_id, n) => plays.push(n),
    ...extra,
  });
  net.room = room;
  return { room, lobby, plays };
}

test('8 players race: host-authoritative order, 10 s rule, DNF shared last rank, password, capacity', { timeout: 120_000 }, async () => {
  const net = new MemNet();
  const clients = Array.from({ length: 8 }, (_, i) => new Client('u' + (i + 1), '봇' + (i + 1)));
  // no draft / catch-up: the bots replay one precomputed run blindly, extra speed would throw off their jumps
  const { room, lobby, plays } = makeRoom(net, 'u1', 'pw', { draft: false });
  try {
    const map = OFFICIAL_MAPS.find((m) => m.id === 'off-brawl-8')!;
    const plan = solve(new Level(map.data), 0)!;
    assert.ok(plan, 'solver found a route');
    const delays = [0, 60, 180, 300, 500, 700, 900, 1200];
    const [host, ...rest] = clients;
    assert.ok((await net.join(host)).ok, 'host joins its own room without the password');
    const bad = await net.join(rest[0], 'nope');
    assert.equal(bad.ok, false);
    assert.equal(bad.needPassword, true);
    for (const c of rest) { const j = await net.join(c, 'pw'); assert.ok(j.ok, JSON.stringify(j)); }
    const ninth = await net.join(new Client('u9', '구번째'), 'pw');
    assert.equal(ninth.ok, false, 'ninth player rejected (room full)');
    assert.equal(room.members.size, 8);
    assert.equal((lobby.at(-1) as { players: number }).players, 8, 'lobby presence summary updated');

    // only the host can start, and only when everyone is ready
    assert.equal((await rest[0].call('room:start')).ok, false);
    assert.equal((await host.call('room:start')).ok, false);
    for (const c of rest) assert.ok((await c.call('room:ready', true)).ok);

    const finishes: FinishEvent[] = [];
    host.on('race:finish', (f: FinishEvent) => finishes.push(f));
    const resultP = host.once<RaceResult>('race:result', 90_000);
    const startP = clients.map((c) => c.once<RaceStartPayload>('race:start'));
    const st = await host.call('room:start');
    assert.ok(st.ok, JSON.stringify(st));
    const start = (await Promise.all(startP))[0];
    assert.deepEqual(plays, [8], 'play counter bumped once with the racer count');
    assert.equal(room.phase(), 'countdown');
    assert.equal((await net.join(new Client('u10', '늦은이'), 'pw')).ok, false, 'no joining mid-race');

    // Each bot streams one command per tick in real time, like a real client.
    const timers = clients.map((c, i) => {
      let seq = 0;
      let next = 0;
      return setInterval(() => {
        const tick = Math.floor((Date.now() - start.startAt) / TICK_MS);
        const cmds: [number, number, number][] = [];
        while (next <= tick) {
          const k = next - delays[i];
          cmds.push([++seq, next, k < 0 ? 0 : plan[k] ?? 2]);
          next++;
        }
        if (cmds.length) c.emit('race:input', cmds);
      }, 16);
    });
    const result = await resultP;
    timers.forEach(clearInterval);

    console.log('  finishes:', finishes.map((f) => `#${f.rank} ${clients.find((c) => c.userId === f.userId)?.nick} ${(f.ms / 1000).toFixed(2)}s`).join(' | '));
    const order = finishes.map((f) => clients.findIndex((c) => c.userId === f.userId));
    assert.deepEqual(order, [...order].sort((a, b) => a - b), 'finish order follows start delays');
    assert.ok(finishes.length >= 3);
    const first = finishes[0];
    assert.equal(first.endTick, Math.round(first.ms / TICK_MS) + 600, 'race ends exactly 10 s after the first finisher');
    for (const f of finishes) assert.ok(f.ms <= first.ms + 10_000 + 50, 'nobody finishes after the 10 s window');
    assert.equal(result.rows.length, 8);
    const dnf = result.rows.filter((r) => !r.finished);
    assert.equal(dnf.length, 8 - finishes.length);
    assert.ok(dnf.length >= 2, 'late bots are DNF');
    for (const r of dnf) assert.equal(r.rank, finishes.length + 1, 'DNF share last rank');
    for (const r of result.rows.filter((x) => x.finished)) assert.equal(r.rank, finishes.find((f) => f.userId === r.userId)!.rank);
    assert.ok(result.rows[0].counters && result.rows[0].counters.jumps > 0, 'host reports gameplay counters');
    assert.equal(result.rows[0].reward, undefined, 'the host does not hand out rewards');
    // every client got the same result
    await sleep(20);
    for (const c of clients) assert.equal(c.last<RaceResult>('race:result')?.raceId, result.raceId);
    assert.equal(host.last<RoomState>('room:state')?.phase, 'waiting', 'room returns to waiting');
    assert.ok(host.last<RoomState>('room:state')?.lastResult);
  } finally {
    room.close();
  }
});

test('reconnect within grace keeps the seat; mid-race reconnect resumes', { timeout: 30_000 }, async () => {
  const net = new MemNet();
  const { room } = makeRoom(net, 'h');
  const host = new Client('h', '방장');
  const a = new Client('a', '에이');
  const b = new Client('b', '비');
  try {
    await net.join(host); await net.join(a); await net.join(b);
    net.cut(a);
    await sleep(5);
    let st = room.state();
    assert.equal(st.members.find((m) => m.id === 'a')?.connected, false, 'shown as disconnected');
    assert.equal(st.members.length, 3, 'seat kept during grace');
    const re = await net.join(a);
    assert.ok(re.ok);
    st = room.state();
    assert.equal(st.members.find((m) => m.id === 'a')?.connected, true);
    assert.equal(st.members.length, 3);
    assert.ok(room.chat.some((c) => c.text.includes('다시 연결')));

    // a second tab with the same account takes over the seat
    const a2 = new Client('a', '에이');
    const replaced = a.once('session:replaced', 1000);
    await net.join(a2);
    await replaced;
    assert.equal(room.state().members.length, 3);

    await a2.call('room:ready', true); await b.call('room:ready', true);
    const started = host.once<RaceStartPayload>('race:start');
    assert.ok((await host.call('room:start')).ok);
    await started;
    net.cut(b);
    await sleep(5);
    const resumeP = new Promise<ResumePayload>((res) => { const c = b; c.on('race:resume', res); });
    assert.ok((await net.join(b)).ok, 'racer may rejoin a running race');
    const resume = await resumeP;
    assert.ok(resume.self, 'resume carries the authoritative state');
    assert.equal(resume.start.raceId, room.race?.id);
  } finally {
    room.close();
  }
});

test('kick bans for a while; only the host may kick; chat rate limit', { timeout: 30_000 }, async () => {
  const net = new MemNet();
  const { room } = makeRoom(net, 'h');
  const host = new Client('h', '방장');
  const a = new Client('a', '에이');
  const b = new Client('b', '비');
  try {
    await net.join(host); await net.join(a); await net.join(b);
    assert.equal((await a.call('room:kick', 'b')).ok, false, 'members cannot kick');
    const kicked = b.once('room:kicked', 1000);
    assert.ok((await host.call('room:kick', 'b')).ok);
    await kicked;
    await sleep(350);
    assert.equal(b.closed, true, 'link closed after the kick');
    assert.equal(room.members.has('b'), false);
    const again = await net.join(b);
    assert.equal(again.ok, false);
    assert.match(again.error, /강퇴/);

    for (let i = 0; i < 7; i++) a.emit('room:chat', '안녕 ' + i);
    await sleep(10);
    assert.equal(room.chat.filter((c) => c.fromId === 'a').length, 5, 'chat limited to 5 per 5 s');
    assert.ok(a.log.some((p) => p.e === 'room:chat' && (p.a[0] as { id: number }).id === -1), 'sender warned');

    // map change by host via loader; members cannot change maps
    assert.equal((await a.call('room:setMap', 'off-starlight')).ok, false);
    assert.ok((await host.call('room:setMap', 'off-starlight')).ok);
    assert.equal(room.state().map.id, 'off-starlight');
    assert.equal((await host.call('room:setMap', 'nope')).ok, false);
  } finally {
    room.close();
  }
});

test('host migration: leaving host hands the waiting room to the next member', { timeout: 30_000 }, async () => {
  const net = new MemNet();
  const { room } = makeRoom(net, 'h', 'secret');
  const host = new Client('h', '방장');
  const a = new Client('a', '에이');
  const b = new Client('b', '비');
  try {
    await net.join(host); await net.join(a, 'secret'); await net.join(b, 'secret');
    host.emit('room:chat', '곧 나갈게');
    const migA = a.once<MigratePayload>('room:migrate', 1000);
    const migB = b.once<MigratePayload>('room:migrate', 1000);
    assert.equal(room.handOff(null, false), 'a', 'earliest joined member becomes host');
    const [pa, pb] = await Promise.all([migA, migB]);
    assert.equal(pa.newHostId, 'a');
    assert.deepEqual(pb, pa);
    assert.equal(room.closed, true);
    assert.equal(host.log.some((p) => p.e === 'room:migrate'), false, 'leaving host is not part of the new room');
    assert.deepEqual(pa.state.members.map((m) => m.id).sort(), ['a', 'b']);

    // "a" starts a new HostRoom from the hand-off state; "b" reconnects without the password
    const net2 = new MemNet();
    const room2 = HostRoom.fromMigration(pa.state, loaded(pa.state.map.id), {
      hostId: 'a', transport: net2,
      loadMap: async (id) => loaded(id), randomMap: async () => null,
    });
    net2.room = room2;
    try {
      assert.ok((await net2.join(a)).ok);
      const rb = await net2.join(b);
      assert.ok(rb.ok, 'previous member re-attaches without the password');
      assert.equal(room2.password, 'secret', 'password carried over');
      assert.ok(room2.chat.some((c) => c.text === '곧 나갈게'), 'chat carried over');
      const st = room2.state();
      assert.equal(st.hostId, 'a');
      assert.deepEqual(st.members.map((m) => m.id), ['a', 'b']);
      assert.ok(st.members.every((m) => m.connected));
      const stranger = await net2.join(new Client('z', '낯선이'), 'wrong');
      assert.equal(stranger.ok, false, 'newcomers still need the password');

      // explicit transfer: old host stays as a member of the next room
      const mig = b.once<MigratePayload>('room:migrate', 1000);
      const selfMig = a.once<MigratePayload>('room:migrate', 1000);
      assert.ok((await a.call('room:host', 'b')).ok);
      const [p2] = await Promise.all([mig, selfMig]);
      assert.equal(p2.newHostId, 'b');
      assert.deepEqual(p2.state.members.map((m) => m.id).sort(), ['a', 'b'], 'transferring host stays in the room');
    } finally {
      room2.close();
    }
  } finally {
    room.close();
  }
});

test('host leaving mid-race closes the room for everyone', { timeout: 30_000 }, async () => {
  const net = new MemNet();
  const { room } = makeRoom(net, 'h');
  const host = new Client('h', '방장');
  const a = new Client('a', '에이');
  try {
    await net.join(host); await net.join(a);
    await a.call('room:ready', true);
    assert.ok((await host.call('room:start')).ok);
    const closed = a.once<{ reason: string }>('room:closed', 1000);
    assert.equal(room.handOff(null, false), null);
    assert.match((await closed).reason, /레이스가 종료/);
    assert.equal(room.closed, true);
  } finally {
    room.close();
  }
});

test('random map mode picks a map at start', { timeout: 30_000 }, async () => {
  const net = new MemNet();
  const { room } = makeRoom(net, 'h');
  const host = new Client('h', '방장');
  try {
    await net.join(host);
    assert.ok((await host.call('room:settings', { mapMode: 'random', name: '새 이름' })).ok);
    assert.equal(room.summary().mapName, '랜덤 맵');
    const started = host.once<RaceStartPayload>('race:start');
    assert.ok((await host.call('room:start')).ok);
    assert.equal((await started).mapId, 'off-first-dash');
    assert.equal(room.name, '새 이름');
  } finally {
    room.close();
  }
});
