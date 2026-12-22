// Realtime connection: Socket.IO with auth token, automatic reconnection and server clock sync.
import { io, type Socket } from 'socket.io-client';

export type ConnState = 'offline' | 'connecting' | 'online' | 'reconnecting';

class Net {
  socket: Socket | null = null;
  state: ConnState = 'offline';
  private listeners = new Set<() => void>();
  /** serverTime ≈ Date.now() + offset */
  offset = 0;
  rtt = 0;
  private samples: { off: number; rtt: number }[] = [];
  private syncTimer: number | null = null;

  connect(base: string, token: string) {
    this.disconnect();
    const s = io(base || undefined, {
      auth: { token },
      transports: ['websocket', 'polling'],
      reconnection: true,
      reconnectionDelay: 600,
      reconnectionDelayMax: 4000,
    });
    this.socket = s;
    this.set('connecting');
    s.on('connect', () => {
      this.set('online');
      this.samples = [];
      this.syncBurst();
    });
    s.on('disconnect', () => this.set(s.active ? 'reconnecting' : 'offline'));
    s.io.on('reconnect_attempt', () => this.set('reconnecting'));
    s.on('connect_error', () => this.set(s.active ? 'reconnecting' : 'offline'));
    s.on('session:replaced', () => {
      s.io.opts.reconnection = false;
      this.set('offline');
      window.dispatchEvent(new CustomEvent('br:replaced'));
    });
    if (this.syncTimer) clearInterval(this.syncTimer);
    this.syncTimer = window.setInterval(() => this.ping(), 2500);
  }

  disconnect() {
    if (this.socket) {
      this.socket.removeAllListeners();
      this.socket.disconnect();
      this.socket = null;
    }
    if (this.syncTimer) { clearInterval(this.syncTimer); this.syncTimer = null; }
    this.set('offline');
  }

  private set(s: ConnState) {
    if (this.state === s) return;
    this.state = s;
    this.listeners.forEach((l) => l());
  }

  subscribe(fn: () => void) {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  }

  private syncBurst() {
    for (let i = 0; i < 5; i++) setTimeout(() => this.ping(), i * 120);
  }

  private ping() {
    const s = this.socket;
    if (!s?.connected) return;
    const t0 = performance.now();
    const w0 = Date.now();
    s.timeout(3000).emit('time:ping', w0, (err: Error | null, r: { t: number; s: number }) => {
      if (err || !r) return;
      const rtt = performance.now() - t0;
      const off = r.s + rtt / 2 - (w0 + rtt);
      this.samples.push({ off, rtt });
      if (this.samples.length > 10) this.samples.shift();
      // use the offsets from the lowest-latency samples (least queuing noise)
      const best = [...this.samples].sort((a, b) => a.rtt - b.rtt).slice(0, 3);
      this.offset = best.reduce((a, b) => a + b.off, 0) / best.length;
      this.rtt = best[0].rtt;
    });
  }

  serverNow() { return Date.now() + this.offset; }

  emit(ev: string, ...args: unknown[]) {
    this.socket?.emit(ev, ...args);
  }

  /** emit with ack + timeout */
  call<T = { ok: boolean; error?: string }>(ev: string, ...args: unknown[]): Promise<T & { ok: boolean; error?: string }> {
    return new Promise((res) => {
      const s = this.socket;
      if (!s?.connected) return res({ ok: false, error: '서버와 연결되어 있지 않아요.' } as T & { ok: boolean; error?: string });
      s.timeout(8000).emit(ev, ...args, (err: Error | null, r: T & { ok: boolean; error?: string }) => {
        if (err) res({ ok: false, error: '서버 응답이 없어요.' } as T & { ok: boolean; error?: string });
        else res(r);
      });
    });
  }

  on<T = unknown>(ev: string, fn: (...a: T[]) => void) {
    const s = this.socket;
    s?.on(ev, fn as (...a: unknown[]) => void);
    return () => { s?.off(ev, fn as (...a: unknown[]) => void); };
  }
}

export const net = new Net();
