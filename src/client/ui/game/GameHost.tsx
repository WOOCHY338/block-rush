// Mounts a GameView + session and drives the requestAnimationFrame loop outside React.
import { useEffect, useRef, useState } from 'react';
import type { GameView } from '../../game/view.ts';
import type { Input } from '../../game/input.ts';
import { touchShown } from '../../game/input.ts';
import { IN_LEFT, IN_RIGHT, IN_JUMP, IN_DASH } from '../../../shared/physics.ts';
import { settings } from '../../state/settings.ts';
import { Icon } from '../common.tsx';
import { audio } from '../../game/audio/audio.ts';

export { touchShown };

export interface Session {
  view: GameView;
  input?: Input;
  frame(dt: number): void;
  destroy(): void;
}

export function GameHost({ create, onFrame }: { create: (el: HTMLDivElement) => Session; onFrame?: (s: Session, dt: number) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [session, setSession] = useState<Session | null>(null);
  const frameRef = useRef(onFrame);
  frameRef.current = onFrame;
  const [fps, setFps] = useState(0);

  useEffect(() => {
    const s = create(ref.current!);
    setSession(s);
    let raf = 0;
    let last = performance.now();
    let frames = 0, acc = 0;
    const loop = (now: number) => {
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      try {
        s.frame(dt);
        s.view.update(dt);
        s.view.render();
        frameRef.current?.(s, dt);
      } catch (e) {
        console.error(e);
      }
      frames++; acc += dt;
      if (acc >= 0.5) { setFps(Math.round(frames / acc)); frames = 0; acc = 0; }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => { cancelAnimationFrame(raf); s.destroy(); s.view.destroy(); };
  }, []);

  return (
    <>
      <div className="stage" ref={ref} />
      {session?.input && <TouchControls input={session.input} />}
      {settings.get().fps && <div style={{ position: 'absolute', right: 8, bottom: 6, color: '#9eadc4', fontSize: 12 }}>{fps} FPS</div>}
    </>
  );
}

/** For HUD buttons: browsers send no click for a tap while another finger holds a pad. */
export const tapProps = (act: () => void) => ({
  onClick: act,
  onTouchEnd: (e: React.TouchEvent<HTMLButtonElement>) => {
    if (e.cancelable) e.preventDefault(); // no click on top of this, nor on what opens under the finger
    const t = e.changedTouches[0], r = e.currentTarget.getBoundingClientRect();
    if (t.clientX < r.left || t.clientX > r.right || t.clientY < r.top || t.clientY > r.bottom) return;
    audio.play('click');
    act();
  },
});

/** Which pad a finger is on: the nearest one of its side. The current pad keeps a small margin. */
function padUnder(pads: HTMLElement[], x: number, y: number, cur: number): number {
  let best = 0, bd = Infinity;
  for (const p of pads) {
    const r = p.getBoundingClientRect(), bit = Number(p.dataset.bit);
    const d = Math.hypot(Math.max(r.left - x, 0, x - r.right), Math.max(r.top - y, 0, y - r.bottom)) - (bit === cur ? 4 : 0);
    if (d < bd) { bd = d; best = bit; }
  }
  return best;
}

const PADS: [side: string, pads: [bit: number, cls: string, icon: 'back' | 'dash', label: string][]][] = [
  ['l', [[IN_LEFT, 'left', 'back', ''], [IN_RIGHT, 'right', 'back', '']]],
  ['r', [[IN_DASH, 'dash', 'dash', '대시'], [IN_JUMP, 'jump', 'back', '점프']]],
];

/** One touch zone per side, larger than its pads. Every finger presses the pad nearest to it and can
 *  slide to the other one. Handled outside React so a press reaches the next simulation tick. */
export function TouchControls({ input }: { input: Input }) {
  const box = useRef<HTMLDivElement>(null);
  const show = touchShown();
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const fingers = new Map<number, { pads: HTMLElement[]; bit: number }>();
    const all = [...el.querySelectorAll<HTMLElement>('.pad')];
    const apply = () => {
      let b = 0;
      for (const f of fingers.values()) b |= f.bit;
      input.touch = b;
      for (const p of all) p.classList.toggle('on', (b & Number(p.dataset.bit)) !== 0);
    };
    const clear = () => { fingers.clear(); apply(); };
    const down = (e: PointerEvent) => {
      const zone = (e.target as HTMLElement).closest<HTMLElement>('.tzone');
      if (!zone || (e.pointerType === 'mouse' && e.button !== 0)) return;
      try { zone.setPointerCapture(e.pointerId); } catch { /* already lifted */ }
      const pads = [...zone.querySelectorAll<HTMLElement>('.pad')];
      fingers.set(e.pointerId, { pads, bit: padUnder(pads, e.clientX, e.clientY, 0) });
      apply();
    };
    const move = (e: PointerEvent) => {
      const f = fingers.get(e.pointerId);
      if (!f) return;
      const bit = padUnder(f.pads, e.clientX, e.clientY, f.bit);
      if (bit !== f.bit) { f.bit = bit; apply(); }
    };
    const up = (e: PointerEvent) => { if (fingers.delete(e.pointerId)) apply(); };
    const stop = (e: Event) => { if (e.cancelable) e.preventDefault(); }; // no scroll, zoom, callout or long-press menu
    const hidden = () => { if (document.hidden) clear(); };
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointermove', move);
    for (const t of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) el.addEventListener(t, up);
    for (const t of ['touchstart', 'touchmove'] as const) el.addEventListener(t, stop, { passive: false });
    el.addEventListener('contextmenu', stop);
    document.addEventListener('visibilitychange', hidden);
    window.addEventListener('blur', clear);
    input.onClearTouch = () => { fingers.clear(); apply(); };
    return () => { // the listeners on `el` go with it
      document.removeEventListener('visibilitychange', hidden);
      window.removeEventListener('blur', clear);
      input.onClearTouch = null;
      input.touch = 0;
    };
  }, [input, show]);
  if (!show) return null;
  return (
    <>
      <div className="touch" ref={box}>
        {PADS.map(([side, pads]) => (
          <div key={side} className={'tzone ' + side}>
            {pads.map(([bit, cls, icon, label]) => (
              <div key={cls} className={'pad ' + cls} data-bit={bit}><Icon name={icon} scale={2} />{label && <span>{label}</span>}</div>
            ))}
          </div>
        ))}
      </div>
      <RotateHint />
    </>
  );
}

const HINT_KEY = 'br.rotateHint';

/** Upright phones only (CSS). Buttons, so touching it is not a start dash tap. */
function RotateHint() {
  const [on, setOn] = useState(() => { try { return sessionStorage.getItem(HINT_KEY) !== '1'; } catch { return true; } });
  useEffect(() => {
    if (!on) return;
    const t = setTimeout(() => setOn(false), 8000);
    return () => clearTimeout(t);
  }, [on]);
  if (!on) return null;
  const close = () => { try { sessionStorage.setItem(HINT_KEY, '1'); } catch { /* private mode */ } setOn(false); };
  const rotate = async () => {
    close();
    try {
      await document.documentElement.requestFullscreen?.({ navigationUI: 'hide' });
      await (screen.orientation as unknown as { lock?: (o: string) => Promise<void> } | undefined)?.lock?.('landscape');
    } catch { /* iPhone, or not allowed: the player turns the phone */ }
  };
  return (
    <div className="rot-hint">
      <button onClick={() => void rotate()}>가로로 돌리면 더 넓게 보여요</button>
      <button onClick={close} aria-label="닫기"><Icon name="close" scale={1} /></button>
    </div>
  );
}
