// Relay fallback for rooms: when no direct WebRTC path exists between a member and the host
// (symmetric NAT on school / company networks, blocked UDP, mDNS not resolvable between PCs) and
// no TURN server is configured, room packets travel through the room's Supabase Realtime broadcast
// channel instead. Slower than P2P but it connects everywhere the lobby itself works.
//
// Realtime has a message quota, so each tab sends at most one broadcast per RELAY_FLUSH_MS:
// all queued reliable packets are batched, and race snapshots are "latest wins". The host sends a
// single broadcast to '*' carrying one batch per relayed member.
import type { Packet } from '../../shared/protocol.ts';
import type { RoomSignal, SignalMsg } from './signaling.ts';
import { type Link, Dechunker, chunkify, P2PError, startTicker } from './p2p.ts';

export const RELAY_FLUSH_MS = 100;
/** max characters of packet data per broadcast (Realtime's payload cap is well above this) */
const MAX_MSG = 48_000;
const PIECE = 16_000;
const KEEPALIVE_MS = 3_000; // lets the other side notice a vanished tab (no ICE state to watch)
const IDLE_MS = 15_000;

/** q = sequence number of c[0]; s = latest snapshot (unreliable) */
interface Batch { q: number; c: string[]; s?: string }
interface RelayData { b: Record<string, Batch> }

const live = new Set<RelayPump>();
let unloadHooked = false;
/** tell the other side right away when this tab goes away (instead of after IDLE_MS of silence) */
function hookUnload() {
  if (unloadHooked || typeof window === 'undefined') return;
  unloadHooked = true;
  window.addEventListener('pagehide', () => {
    for (const p of [...live]) for (const l of [...p.links.values()]) l.closeSoon('unload');
  });
}

export class RelayPump {
  readonly links = new Map<string, RelayLink>();
  private stop: (() => void) | null = null;
  private lastTx = 0;
  readonly sig: RoomSignal;
  readonly asHost: boolean;

  constructor(sig: RoomSignal, asHost: boolean) { this.sig = sig; this.asHost = asHost; }

  /** key under which batches for this tab are filed */
  private get selfKey() { return this.asHost ? 'host' : this.sig.peerId; }

  add(remote: string): RelayLink {
    this.links.get(remote)?.close('replaced');
    const link = new RelayLink(this, remote);
    this.links.set(remote, link);
    if (!this.stop) this.stop = startTicker(() => this.tick(), RELAY_FLUSH_MS); // worker timer: not throttled in hidden tabs
    live.add(this);
    hookUnload();
    return link;
  }

  /** called by a link when it closes */
  detach(link: RelayLink, notify: boolean) {
    if (this.links.get(link.remote) === link) this.links.delete(link.remote);
    if (notify) this.sig.send(this.asHost ? link.remote : 'host', 'rbye', {});
    if (!this.links.size) { live.delete(this); if (this.stop) { this.stop(); this.stop = null; } }
  }

  /** an incoming 'rd' / 'rbye' signal */
  receive(m: SignalMsg) {
    const link = this.links.get(this.asHost ? m.from : 'host');
    if (!link) return;
    if (m.kind === 'rbye') { link.close('relay-closed', false); return; }
    const b = (m.data as RelayData | null)?.b?.[this.selfKey];
    if (b && Array.isArray(b.c)) link.deliver(b);
  }

  private tick() {
    const now = Date.now();
    for (const l of [...this.links.values()]) if (now - l.lastRx > IDLE_MS) l.close('relay-timeout', false);
    this.flush(now - this.lastTx > KEEPALIVE_MS);
  }

  /** send everything queued now (one broadcast, more only for very large data) */
  flush(keepalive = false) {
    if (!this.links.size) return;
    for (let guard = 0; guard < 64; guard++) {
      let budget = MAX_MSG;
      const b: Record<string, Batch> = {};
      let any = false;
      for (const l of this.links.values()) {
        const part = l.take(budget, keepalive);
        if (!part) continue;
        b[l.remote] = part;
        any = true;
        budget -= part.c.reduce((n, x) => n + x.length, 0) + (part.s?.length ?? 0);
        if (budget <= 0) break;
      }
      keepalive = false;
      if (!any) return;
      this.lastTx = Date.now();
      this.sig.send(this.asHost ? '*' : 'host', 'rd', { b } satisfies RelayData);
      if (budget > 0) return;
    }
  }
}

export class RelayLink implements Link {
  readonly relayed = true;
  closed = false;
  readonly remote: string;
  lastRx = Date.now();
  onClose: (why: string) => void = () => undefined;
  private pump: RelayPump;
  private out: string[] = [];
  private outSeq = 0; // sequence number of out[0]
  private snap: string | null = null;
  private inSeq = 0;
  private chunks = new Dechunker();
  private chunkSeq = 0;
  private early: [Packet, boolean][] | null = [];
  private handler: (p: Packet, fast: boolean) => void = () => undefined;

  constructor(pump: RelayPump, remote: string) { this.pump = pump; this.remote = remote; }

  get onPacket() { return this.handler; }
  set onPacket(fn: (p: Packet, fast: boolean) => void) {
    this.handler = fn;
    const q = this.early;
    this.early = null;
    if (q) for (const [p, f] of q) fn(p, f);
  }

  send(p: Packet, fast = false) {
    if (this.closed) return;
    const raw = JSON.stringify(p);
    if (fast) { this.snap = raw; return; }
    for (const part of chunkify(raw, 'r' + (++this.chunkSeq).toString(36), PIECE)) this.out.push(part);
  }

  /** next batch to send, within `budget` characters (at least one entry) */
  take(budget: number, keepalive: boolean): Batch | null {
    if (this.closed || (!this.out.length && this.snap === null && !keepalive)) return null;
    const c: string[] = [];
    let used = 0;
    while (this.out.length && (c.length === 0 || used + this.out[0].length <= budget)) {
      const x = this.out.shift()!;
      used += x.length;
      c.push(x);
    }
    const batch: Batch = { q: this.outSeq, c };
    this.outSeq += c.length;
    if (this.snap !== null && used + this.snap.length <= budget) { batch.s = this.snap; this.snap = null; }
    return batch;
  }

  deliver(b: Batch) {
    if (this.closed) return;
    this.lastRx = Date.now();
    if (typeof b.q !== 'number') return;
    if (b.q > this.inSeq) { this.close('relay-gap', true); return; } // lost a message: reconnect
    for (let i = this.inSeq - b.q; i < b.c.length; i++) {
      this.inSeq++;
      const raw = this.chunks.feed(String(b.c[i]));
      if (raw !== null) this.packet(raw, false);
    }
    if (typeof b.s === 'string') this.packet(b.s, true);
  }

  private packet(raw: string, fast: boolean) {
    let p: Packet;
    try { p = JSON.parse(raw) as Packet; } catch { return; }
    if (this.early) { if (this.early.length < 256) this.early.push([p, fast]); return; }
    this.handler(p, fast);
  }

  /** flush what is queued (synchronously, before the signaling channel may be closed), then close */
  closeSoon(why = 'bye') {
    if (this.closed) return;
    this.pump.flush();
    this.close(why);
  }

  close(why = 'bye', notify = true) {
    if (this.closed) return;
    this.closed = true;
    this.pump.detach(this, notify);
    this.onClose(why);
  }
}

/** Member side: ask the host to talk through the relay. Resolves once the host accepted. */
export function relayDial(sig: RoomSignal, onSignal: (fn: (m: SignalMsg) => void) => void, timeoutMs = 7000): Promise<RelayLink> {
  const pump = new RelayPump(sig, false);
  const link = pump.add('host');
  return new Promise((res, rej) => {
    let ok = false;
    const t = setTimeout(() => { link.onClose = () => undefined; link.close('relay-timeout', false); rej(new P2PError('signal-timeout', 'relay: no answer')); }, timeoutMs);
    onSignal((m) => {
      if (m.kind === 'rd' || m.kind === 'rbye') { pump.receive(m); return; }
      if (ok) return;
      if (m.kind === 'relay-ok') { ok = true; clearTimeout(t); res(link); }
      if (m.kind === 'bye') {
        clearTimeout(t);
        link.onClose = () => undefined;
        link.close('refused', false);
        rej(new P2PError('closed', String((m.data as { reason?: string })?.reason ?? 'refused')));
      }
    });
    sig.send('host', 'relay', {});
  });
}
