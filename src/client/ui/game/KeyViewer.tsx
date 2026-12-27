// Shows which keys are held, for the player or a recorded run.
import { useEffect, useRef } from 'react';
import { IN_LEFT, IN_RIGHT, IN_JUMP, IN_DASH } from '../../../shared/physics.ts';

const KEYS: [number, string, string][] = [[IN_LEFT, '◀', ''], [IN_RIGHT, '▶', ''], [IN_JUMP, '점프', ' wide'], [IN_DASH, '대시', ' wide']];

export function KeyViewer({ bits, label }: { bits: () => number; label?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const get = useRef(bits);
  get.current = bits;
  useEffect(() => {
    let raf = 0, last = -1;
    const loop = () => {
      const b = get.current();
      if (b !== last && ref.current) {
        last = b;
        KEYS.forEach(([bit], i) => ref.current!.children[i].classList.toggle('on', (b & bit) !== 0));
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, []);
  return (
    <div className="keyview">
      {label && <div className="small ell who">{label}</div>}
      <div className="keys" ref={ref}>{KEYS.map(([bit, t, c]) => <span key={bit} className={'k' + c}>{t}</span>)}</div>
    </div>
  );
}
