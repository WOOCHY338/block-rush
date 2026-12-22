import { spawn, type ChildProcess } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import net from 'node:net';

/** A port nothing listens on (avoids clashing with a leftover server). */
function freePort(): Promise<number> {
  return new Promise((res, rej) => {
    const s = net.createServer();
    s.once('error', rej);
    s.listen(0, '127.0.0.1', () => { const p = (s.address() as net.AddressInfo).port; s.close(() => res(p)); });
  });
}

export async function startServer(_preferred?: number): Promise<{ proc: ChildProcess; url: string; stop: () => Promise<void> }> {
  const port = await freePort();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'br-test-'));
  const proc = spawn(process.execPath, ['src/server/index.ts'], {
    env: { ...process.env, PORT: String(port), BR_DB: path.join(dir, 'test.db') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  proc.stdout!.on('data', (d) => (log += d));
  proc.stderr!.on('data', (d) => (log += d));
  const url = `http://localhost:${port}`;
  for (let i = 0; i < 100; i++) {
    try {
      const r = await fetch(url + '/api/health');
      if (r.ok) break;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 100));
    if (i === 99) throw new Error('server did not start:\n' + log);
  }
  return {
    proc, url,
    stop: async () => {
      proc.kill();
      await new Promise((r) => setTimeout(r, 200));
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* windows lock */ }
    },
  };
}

export async function api(url: string, method: string, p: string, body?: unknown, token?: string) {
  const r = await fetch(url + '/api' + p, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return r.json() as Promise<any>;
}
