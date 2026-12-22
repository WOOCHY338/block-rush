// End-to-end: 8 real Socket.IO clients race on the authoritative server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { io as ioc, type Socket } from 'socket.io-client';
import { startServer, api } from './helpers.ts';
import { OFFICIAL_MAPS } from '../src/shared/officialMaps.ts';
import { Level } from '../src/shared/map.ts';
import { solve } from '../src/shared/solver.ts';
import { TICK_MS } from '../src/shared/physics.ts';
import type { RaceStartPayload, RaceResult, FinishEvent, RoomState } from '../src/shared/protocol.ts';

const emitAck = (s: Socket, ev: string, ...args: unknown[]) => new Promise<any>((res) => s.emit(ev, ...args, res));
const once = <T>(s: Socket, ev: string, ms = 20000) => new Promise<T>((res, rej) => {
  const t = setTimeout(() => rej(new Error('timeout waiting ' + ev)), ms);
  s.once(ev, (v: T) => { clearTimeout(t); res(v); });
});

test('8 players race: server-authoritative finish order, 10s rule, DNF, rewards', { timeout: 90_000 }, async () => {
  const srv = await startServer(3291);
  const sockets: Socket[] = [];
  try {
    const map = OFFICIAL_MAPS.find((m) => m.id === 'off-brawl-8')!;
    const plan = solve(new Level(map.data), 0)!;
    assert.ok(plan);
    const delays = [0, 60, 180, 300, 500, 700, 900, 1200];
    const users: { token: string; id: string; nick: string }[] = [];
    for (let i = 0; i < 8; i++) {
      const r = await api(srv.url, 'POST', '/auth/guest', { nickname: '봇' + (i + 1) });
      assert.ok(r.ok, JSON.stringify(r));
      users.push({ token: r.token, id: r.me.profile.id, nick: '봇' + (i + 1) });
    }
    // duplicate nickname rejected
    assert.equal((await api(srv.url, 'POST', '/auth/guest', { nickname: '봇1' })).ok, false);

    for (const u of users) {
      const s = ioc(srv.url, { auth: { token: u.token }, transports: ['websocket'] });
      await once(s, 'connect');
      sockets.push(s);
    }
    const [host, ...rest] = sockets;
    const created = await emitAck(host, 'room:create', { name: '테스트 방', password: 'pw', mapId: map.id, maxPlayers: 8, mapMode: 'host' });
    assert.ok(created.ok, JSON.stringify(created));
    // wrong password
    const bad = await emitAck(rest[0], 'room:join', { roomId: created.roomId, password: 'nope' });
    assert.equal(bad.ok, false);
    for (const s of rest) {
      const j = await emitAck(s, 'room:join', { roomId: created.roomId, password: 'pw' });
      assert.ok(j.ok, JSON.stringify(j));
    }
    // ninth player rejected (room full)
    const extra = await api(srv.url, 'POST', '/auth/guest', { nickname: '구번째' });
    const s9 = ioc(srv.url, { auth: { token: extra.token }, transports: ['websocket'] });
    await once(s9, 'connect');
    const full = await emitAck(s9, 'room:join', { roomId: created.roomId, password: 'pw' });
    assert.equal(full.ok, false);
    s9.close();

    // start blocked until everyone is ready
    const early = await emitAck(host, 'room:start');
    assert.equal(early.ok, false);
    for (const s of rest) assert.ok((await emitAck(s, 'room:ready', true)).ok);

    const finishes: FinishEvent[] = [];
    host.on('race:finish', (f: FinishEvent) => finishes.push(f));
    // keep the latest room state: the server may send it in the same burst as race:result
    let lastState: RoomState | null = null;
    host.on('room:state', (s: RoomState) => { lastState = s; });
    const resultP = once<RaceResult>(host, 'race:result', 60_000);
    const startP = sockets.map((s) => once<RaceStartPayload>(s, 'race:start'));
    const st = await emitAck(host, 'room:start');
    assert.ok(st.ok, JSON.stringify(st));
    const starts = await Promise.all(startP);
    const start = starts[0];
    const offset = start.serverNow - Date.now();

    // Each bot streams one command per tick in real time, like a real client.
    const timers = sockets.map((s, i) => {
      let seq = 0;
      let next = 0;
      return setInterval(() => {
        const tick = Math.floor((Date.now() + offset - start.startAt) / TICK_MS);
        const cmds: [number, number, number][] = [];
        while (next <= tick) {
          const k = next - delays[i];
          const bits = k < 0 ? 0 : plan[k] ?? 2;
          cmds.push([++seq, next, bits]);
          next++;
        }
        if (cmds.length) s.emit('race:input', cmds);
      }, 16);
    });
    const result = await resultP;
    timers.forEach(clearInterval);

    console.log('  finishes:', finishes.map((f) => `#${f.rank} ${users.find((u) => u.id === f.userId)?.nick} ${(f.ms / 1000).toFixed(2)}s`).join(' | '));
    // Finish order must follow the delays; times are server ticks.
    const order = finishes.map((f) => users.findIndex((u) => u.id === f.userId));
    assert.deepEqual(order, [...order].sort((a, b) => a - b), 'finish order follows start delays');
    const first = finishes[0];
    assert.equal(first.endTick, Math.round(first.ms / TICK_MS) + 600, 'race ends exactly 10s after first finisher');
    for (const f of finishes) assert.ok(f.ms <= first.ms + 10_000 + 50, 'nobody finishes after the 10s window');
    // bots delayed by >= 700 ticks cannot make it within 10 s
    const dnf = result.rows.filter((r) => !r.finished);
    assert.equal(result.rows.length, 8);
    assert.equal(dnf.length, 8 - finishes.length);
    assert.ok(dnf.length >= 2, 'late bots are DNF');
    for (const r of dnf) assert.equal(r.rank, finishes.length + 1, 'DNF share last rank');
    assert.ok(result.rows[0].reward && result.rows[0].reward.coins > 0, 'rewards granted');

    for (let i = 0; i < 50 && (lastState as RoomState | null)?.phase !== 'waiting'; i++) await new Promise((r) => setTimeout(r, 100));
    assert.equal((lastState as RoomState | null)?.phase, 'waiting', 'room returns to waiting after the race');
    const me = await api(srv.url, 'GET', '/me', undefined, users[0].token);
    assert.equal(me.me.profile.stats.wins, 1);
    assert.ok(me.me.missions.list.length === 3);
    const m = await api(srv.url, 'GET', '/maps/' + map.id);
    assert.equal(m.map.clears, finishes.length);
    assert.equal(m.records.length, finishes.length);
  } finally {
    sockets.forEach((s) => s.close());
    await srv.stop();
  }
});
