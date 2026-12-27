// Countdown for the start dash: a frame closes in on the block with the number in it. When they
// meet, tap. Hits fill the gauge below, taps off the beat drain it.
import { useEffect, useRef } from 'react';
import { BEATS, GOOD, type StartCharge, type Judge } from '../../game/startdash.ts';
import { START_DASH } from '../../../shared/physics.ts';
import { touchShown } from './GameHost.tsx';

const TEXT: Record<Judge, string> = { perfect: '완벽!', good: '좋아!', off: '박자 놓침! 게이지 감소' };
const GAP = BEATS[0] - BEATS[1];

/** `left`: ms until the start. Drawn straight to the DOM every frame, like the draft gauge. */
export function StartDash({ get }: { get: () => { charge: StartCharge | null; left: number } }) {
  const box = useRef<HTMLDivElement>(null);
  const word = useRef<HTMLDivElement>(null);
  const block = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLElement>(null);
  const gauge = useRef<HTMLSpanElement>(null);
  const bar = useRef<HTMLElement>(null);
  const go = useRef<HTMLDivElement>(null);
  const getRef = useRef(get);
  getRef.current = get;
  useEffect(() => {
    let raf = 0, taps = 0, tapAt = 0, was = false;
    let run: StartCharge | null = null;
    const hint = touchShown() ? '네모가 겹칠 때 화면을 톡!' : '네모가 겹칠 때 아무 키나!';
    const loop = () => {
      raf = requestAnimationFrame(loop);
      const { charge, left } = getRef.current();
      const on = !!charge && left > 0 && left <= 3000;
      if (!box.current || !word.current || !block.current || !frame.current || !gauge.current || !bar.current || !go.current) return;
      box.current.style.visibility = on ? 'visible' : 'hidden';
      if (!on || !charge) {
        if (was && charge && charge.charge > 0 && left <= 0 && left > -500) {
          go.current.textContent = charge.charge >= START_DASH.MAX ? '풀 대시!' : '출발 대시!';
          go.current.className = 'startdash-go';
          void go.current.offsetWidth; // restart the animation
          go.current.className = 'startdash-go show';
        }
        was = false; taps = 0;
        return;
      }
      if (!was || run !== charge) { was = true; run = charge; taps = 0; tapAt = 0; go.current.className = 'startdash-go'; }
      const now = performance.now();
      const last = charge.last;
      if (last && last.n !== taps) {
        taps = last.n; tapAt = now;
        const cls = last.judge === 'off' ? 'bad' : 'hit';
        for (const el of [block.current, gauge.current]) { el.classList.remove('bad', 'hit'); void el.offsetWidth; el.classList.add(cls); }
      }
      const fresh = last && tapAt && now - tapAt < 420 ? last.judge : null;
      if (!fresh) gauge.current.classList.remove('bad');
      const over = left < BEATS[BEATS.length - 1] - GOOD;
      word.current.textContent = fresh ? TEXT[fresh] : over ? '출발!' : hint;
      word.current.className = 'word ' + (fresh ?? '');
      const num = block.current.firstElementChild!;
      const n = String(Math.ceil(left / 1000));
      if (num.textContent !== n) num.textContent = n;
      // the frame closes in on the next beat that was not hit yet, and opens again right after it
      const i = BEATS.findIndex((b, k) => left > b - GOOD && !charge.hits[k]);
      const d = i < 0 ? GAP : left - BEATS[i];
      block.current.classList.toggle('now', i >= 0 && Math.abs(d) <= GOOD);
      frame.current.style.opacity = i < 0 || d > GAP + GOOD ? '0' : '1';
      frame.current.style.transform = `scale(${(1 + Math.max(0, d) / GAP).toFixed(3)})`;
      const c = charge.charge / START_DASH.MAX;
      bar.current.style.width = `${c * 100}%`;
      bar.current.className = c >= 1 ? 'full' : '';
    };
    loop();
    return () => cancelAnimationFrame(raf);
  }, []);
  return (
    <>
      <div className="startdash" ref={box} style={{ visibility: 'hidden' }}>
        <div className="word" ref={word} />
        <div className="beat"><div className="block" ref={block}><b /></div><i ref={frame} /></div>
        <span className="lbl">출발 대시</span>
        <span className="gauge" ref={gauge}><i ref={bar} /></span>
      </div>
      <div className="startdash-go" ref={go} />
    </>
  );
}
