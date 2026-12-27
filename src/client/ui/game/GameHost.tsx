// Mounts a GameView + session and drives the requestAnimationFrame loop outside React.
import { useEffect, useRef, useState } from 'react';
import type { GameView } from '../../game/view.ts';
import type { Input } from '../../game/input.ts';
import { isTouchDevice } from '../../game/input.ts';
import { IN_LEFT, IN_RIGHT, IN_JUMP, IN_DASH } from '../../../shared/physics.ts';
import { settings } from '../../state/settings.ts';
import { Icon } from '../common.tsx';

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

export function touchShown(): boolean {
  const mode = settings.get().touch;
  return mode === 'on' || (mode === 'auto' && isTouchDevice());
}

export function TouchControls({ input }: { input: Input }) {
  const show = touchShown();
  const [bits, setBits] = useState(0);
  if (!show) return null;
  const bind = (bit: number) => ({
    onPointerDown: (e: React.PointerEvent) => { (e.target as HTMLElement).setPointerCapture(e.pointerId); input.touch |= bit; setBits(input.touch); },
    onPointerUp: () => { input.touch &= ~bit; setBits(input.touch); },
    onPointerCancel: () => { input.touch &= ~bit; setBits(input.touch); },
  });
  return (
    <div className="touch">
      <div className="grp">
        <div className={'pad' + (bits & IN_LEFT ? ' on' : '')} {...bind(IN_LEFT)}><Icon name="back" scale={3} /></div>
        <div className={'pad' + (bits & IN_RIGHT ? ' on' : '')} {...bind(IN_RIGHT)} style={{ transform: 'scaleX(-1)' }}><Icon name="back" scale={3} /></div>
      </div>
      <div className="grp">
        <div className={'pad' + (bits & IN_DASH ? ' on' : '')} {...bind(IN_DASH)} title="러시 대시"><Icon name="dash" scale={3} /></div>
        <div className={'pad' + (bits & IN_JUMP ? ' on' : '')} {...bind(IN_JUMP)} style={{ width: 96, height: 96 }}><Icon name="bolt" scale={3} /></div>
      </div>
    </div>
  );
}
