// WebRTC data-channel links between a room host and its members.
// Two channels per link: 'ctl' (reliable, ordered: calls, events, inputs) and
// 'snap' (unordered, maxRetransmits 0: race snapshots — a late snapshot is worthless).
// ICE is gathered fully before the SDP is sent (no trickle): 2 signaling messages per connection.
import type { Packet } from '../../shared/protocol.ts';
import type { RoomSignal, SignalMsg } from './signaling.ts';

export const TURN_KEY = 'br.turn';

export function iceServers(): RTCIceServer[] {
  const list: RTCIceServer[] = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun.cloudflare.com:3478' },
  ];
  try {
    const raw = localStorage.getItem(TURN_KEY);
    if (raw) {
      const extra = JSON.parse(raw) as RTCIceServer[];
      if (Array.isArray(extra)) for (const s of extra) if (s && (typeof s.urls === 'string' || Array.isArray(s.urls))) list.push(s);
    }
  } catch { /* bad JSON: ignore */ }
  return list;
}

export function hasTurn(): boolean {
  return iceServers().some((s) => [s.urls].flat().some((u) => /^turns?:/.test(String(u))));
}

export class P2PError extends Error {
  readonly code: 'signal-timeout' | 'ice-failed' | 'timeout' | 'closed';
  constructor(code: P2PError['code'], msg: string) { super(msg); this.code = code; }
}

const CHUNK = 15_000;

/** What the room code needs from a connection to the host / a member (WebRTC or relayed). */
export interface Link {
  readonly closed: boolean;
  /** true = packets travel through the Supabase relay (no direct P2P path) */
  readonly relayed: boolean;
  onPacket: (p: Packet, fast: boolean) => void;
  onClose: (why: string) => void;
  send(p: Packet, fast?: boolean): void;
  closeSoon(why?: string): void;
  close(why?: string): void;
}

/** Reassembles '~id|i|n|data' chunks; returns the full text when complete, else null. */
export class Dechunker {
  private parts = new Map<string, string[]>();
  feed(raw: string): string | null {
    if (raw.charCodeAt(0) !== 126 /* ~ */) return raw;
    const a = raw.indexOf('|'), b = raw.indexOf('|', a + 1), c = raw.indexOf('|', b + 1);
    const id = raw.slice(1, a), i = Number(raw.slice(a + 1, b)), n = Number(raw.slice(b + 1, c));
    const arr = this.parts.get(id) ?? [];
    arr[i] = raw.slice(c + 1);
    this.parts.set(id, arr);
    if (arr.filter((x) => x !== undefined).length !== n) return null;
    this.parts.delete(id);
    return arr.join('');
  }
}

/** Splits a serialized packet into chunks of at most `size` characters (one string when small). */
export function chunkify(raw: string, id: string, size = CHUNK): string[] {
  if (raw.length <= size) return [raw];
  const n = Math.ceil(raw.length / size);
  const out: string[] = [];
  for (let i = 0; i < n; i++) out.push(`~${id}|${i}|${n}|${raw.slice(i * size, (i + 1) * size)}`);
  return out;
}

/** One established peer connection. */
export class PeerLink implements Link {
  readonly relayed = false;
  readonly pc: RTCPeerConnection;
  private ctl: RTCDataChannel | null = null;
  private snap: RTCDataChannel | null = null;
  private chunks = new Dechunker();
  private chunkSeq = 0;
  closed = false;
  /** why the link closed ('ice-failed', 'channel-closed', ...) */
  closeReason = '';
  /** Packets that arrive before the owner installs onPacket (the remote side may send its first
   *  call the moment the channel opens, while our waitOpen() poll has not resolved yet). */
  private early: [Packet, boolean][] | null = [];
  private handler: (p: Packet, fast: boolean) => void = () => undefined;
  get onPacket() { return this.handler; }
  set onPacket(fn: (p: Packet, fast: boolean) => void) {
    this.handler = fn;
    const q = this.early;
    this.early = null;
    if (q) for (const [p, f] of q) fn(p, f);
  }
  onClose: (why: string) => void = () => undefined;
  private dcTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(pc: RTCPeerConnection) {
    this.pc = pc;
    pc.onconnectionstatechange = () => {
      const s = pc.connectionState;
      if (s === 'failed' || s === 'closed') this.close('ice-' + s);
      else if (s === 'disconnected') {
        // may recover by itself; give it a few seconds
        if (!this.dcTimer) this.dcTimer = setTimeout(() => { this.dcTimer = null; if (pc.connectionState !== 'connected') this.close('ice-disconnected'); }, 5000);
      } else if (s === 'connected' && this.dcTimer) { clearTimeout(this.dcTimer); this.dcTimer = null; }
    };
  }

  attach(dc: RTCDataChannel) {
    if (dc.label === 'snap') this.snap = dc;
    else this.ctl = dc;
    dc.onmessage = (e) => this.receive(String(e.data), dc.label === 'snap');
    dc.onopen = () => this.poke();
    dc.onclose = () => { if (dc.label === 'ctl') this.close('channel-closed'); else this.poke(); };
    this.poke();
  }

  ready(): boolean { return this.ctl?.readyState === 'open'; }

  /** Event-driven (channel open / close), not polled: timers in a background tab are throttled
   *  to once a second or even once a minute, which used to time the link out on a hidden host. */
  waitOpen(ms: number): Promise<void> {
    return new Promise((res, rej) => {
      let done = false;
      const finish = (err: P2PError | null) => {
        if (done) return;
        done = true;
        clearTimeout(t);
        this.waiters.delete(check);
        if (err) rej(err); else res();
      };
      const check = () => {
        // a link that died of ICE failure is an ICE failure, not a refusal (used to surface as "closed")
        if (this.closed) return finish(this.closeReason.startsWith('ice-') ? new P2PError('ice-failed', this.closeReason) : new P2PError('closed', 'closed'));
        if (this.ctl?.readyState === 'open' && (!this.snap || this.snap.readyState !== 'connecting')) finish(null);
      };
      const t = setTimeout(() => {
        check();
        const ice = this.pc.iceConnectionState;
        finish(new P2PError(ice === 'failed' || ice === 'checking' || ice === 'disconnected' ? 'ice-failed' : 'timeout', 'ice ' + ice));
      }, ms);
      this.waiters.add(check);
      check();
    });
  }

  private waiters = new Set<() => void>();
  private poke() { for (const w of [...this.waiters]) w(); }

  private receive(chunk: string, fast: boolean) {
    const raw = this.chunks.feed(chunk); // chunk: ~id|i|n|data
    if (raw === null) return;
    let p: Packet;
    try { p = JSON.parse(raw) as Packet; } catch { return; }
    if (this.early) { if (this.early.length < 256) this.early.push([p, fast]); return; }
    this.handler(p, fast);
  }

  send(p: Packet, fast = false) {
    if (this.closed) return;
    if (fast) {
      const s = this.snap;
      if (s && s.readyState === 'open') {
        if (s.bufferedAmount < 64_000) s.send(JSON.stringify(p));
        return;
      }
    }
    const c = this.ctl;
    if (!c || c.readyState !== 'open') return;
    for (const part of chunkify(JSON.stringify(p), (++this.chunkSeq).toString(36))) c.send(part);
  }

  /** close after queued data has been flushed (or 1 s at most) */
  closeSoon(why = 'bye') {
    const t0 = Date.now();
    const go = () => {
      if (this.closed) return;
      if ((this.ctl?.bufferedAmount ?? 0) > 0 && Date.now() - t0 < 1000) { setTimeout(go, 50); return; }
      this.close(why);
    };
    setTimeout(go, 100);
  }

  close(why = 'bye') {
    if (this.closed) return;
    this.closed = true;
    this.closeReason = why;
    if (this.dcTimer) clearTimeout(this.dcTimer);
    try { this.ctl?.close(); } catch { /* */ }
    try { this.snap?.close(); } catch { /* */ }
    try { this.pc.close(); } catch { /* */ }
    this.poke();
    this.onClose(why);
  }
}

function gathered(pc: RTCPeerConnection, ms: number): Promise<void> {
  return new Promise((res) => {
    if (pc.iceGatheringState === 'complete') return res();
    const t = setTimeout(res, ms); // send what we have (host/srflx candidates usually arrive fast)
    pc.addEventListener('icegatheringstatechange', () => {
      if (pc.iceGatheringState === 'complete') { clearTimeout(t); res(); }
    });
  });
}

/** Member side: open a link to whoever hosts the room. */
export async function dialHost(sig: RoomSignal, onSignal: (fn: (m: SignalMsg) => void) => void, opts: { answerTimeoutMs?: number; openTimeoutMs?: number } = {}): Promise<PeerLink> {
  const pc = new RTCPeerConnection({ iceServers: iceServers() });
  const link = new PeerLink(pc);
  link.attach(pc.createDataChannel('ctl', { ordered: true }));
  link.attach(pc.createDataChannel('snap', { ordered: false, maxRetransmits: 0 }));
  try {
    await pc.setLocalDescription(await pc.createOffer());
    await gathered(pc, 2500);
    const answer = new Promise<RTCSessionDescriptionInit>((res, rej) => {
      const t = setTimeout(() => rej(new P2PError('signal-timeout', 'no answer')), opts.answerTimeoutMs ?? 7000);
      onSignal((m) => {
        if (m.kind === 'answer') { clearTimeout(t); res(m.data as RTCSessionDescriptionInit); }
        if (m.kind === 'bye') { clearTimeout(t); rej(new P2PError('closed', String((m.data as { reason?: string })?.reason ?? 'refused'))); }
      });
    });
    sig.send('host', 'offer', { type: 'offer', sdp: pc.localDescription!.sdp });
    await pc.setRemoteDescription(await answer);
    await link.waitOpen(opts.openTimeoutMs ?? 12_000);
    return link;
  } catch (e) {
    link.onClose = () => undefined;
    link.close('dial-failed');
    throw e;
  }
}

/** Host side: answer offers arriving on the room signaling channel. */
export async function acceptOffer(sig: RoomSignal, m: SignalMsg): Promise<PeerLink> {
  const pc = new RTCPeerConnection({ iceServers: iceServers() });
  const link = new PeerLink(pc);
  pc.ondatachannel = (e) => link.attach(e.channel);
  try {
    await pc.setRemoteDescription(m.data as RTCSessionDescriptionInit);
    await pc.setLocalDescription(await pc.createAnswer());
    await gathered(pc, 2500);
    sig.send(m.from, 'answer', { type: 'answer', sdp: pc.localDescription!.sdp });
    await link.waitOpen(15_000);
    return link;
  } catch (e) {
    link.onClose = () => undefined;
    link.close('accept-failed');
    throw e;
  }
}

/**
 * Steady timer for the host simulation. Timers in a hidden tab are throttled to 1 Hz (or worse);
 * a dedicated worker's timer is not, so the race keeps running if the host switches tabs.
 */
export function startTicker(fn: () => void, ms: number): () => void {
  try {
    const src = `let t=null;onmessage=(e)=>{clearInterval(t);if(e.data>0)t=setInterval(()=>postMessage(0),e.data)}`;
    const url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
    const w = new Worker(url);
    URL.revokeObjectURL(url);
    w.onmessage = () => fn();
    w.postMessage(ms);
    return () => { w.postMessage(0); w.terminate(); };
  } catch {
    const t = setInterval(fn, ms);
    return () => clearInterval(t);
  }
}
