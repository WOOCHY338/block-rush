// Small live stage where the character runs and jumps with real physics, so trails,
// squash/stretch and the equipped cosmetics can be previewed exactly as in a race.
import { useEffect, useRef } from 'react';
import { Level, emptyMap, decodeTiles, encodeTiles } from '../../../shared/map.ts';
import { T, type ThemeId } from '../../../shared/tiles.ts';
import { spawnState, step, IN_LEFT, IN_RIGHT, IN_JUMP } from '../../../shared/physics.ts';
import type { Look } from '../../../shared/cosmetics.ts';
import { GameView } from '../../game/view.ts';

function previewLevel(): Level {
  const m = emptyMap(36, 12);
  const t = decodeTiles(m.tiles, m.w * m.h);
  for (let i = 0; i < t.length; i++) if (t[i] === T.FINISH || t[i] === T.START) t[i] = T.EMPTY;
  // start in the middle
  const groundY = (() => { for (let y = 0; y < m.h; y++) if (t[y * m.w + 4] === T.GROUND) return y; return m.h - 2; })();
  t[(groundY - 1) * m.w + 6] = T.START;
  return new Level({ ...m, tiles: encodeTiles(t) });
}

export function LookPreview({ look, theme = 'meadow', height = 200 }: { look: Look; theme?: ThemeId; height?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const lookRef = useRef(look);
  lookRef.current = look;

  useEffect(() => {
    const el = ref.current!;
    const level = previewLevel();
    const view = new GameView(el, level, theme);
    view.showNames = false;
    view.muted = true;
    view.framing = false;
    view.fixedScale = 2 * Math.min(2, Math.max(1, Math.round(window.devicePixelRatio || 1)));
    view.resize();
    const s = spawnState(level);
    const a = view.addActor('p', lookRef.current, '', true);
    view.follow = 'p';
    let dir = 1, tick = 0, acc = 0, raf = 0, last = performance.now();
    const minX = 3 * 16, maxX = level.pxW - 4 * 16;
    const loop = (now: number) => {
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      acc += dt * 60;
      while (acc >= 1) {
        acc -= 1;
        if (s.x > maxX) dir = -1;
        if (s.x < minX) dir = 1;
        const phase = tick % 150;
        let bits = dir > 0 ? IN_RIGHT : IN_LEFT;
        if (phase < 14 || (phase > 70 && phase < 76)) bits |= IN_JUMP;
        if (phase > 120 && phase < 140) bits = 0; // pause to show idle
        const ev = step(level, s, bits, tick++, 0);
        a.x = s.x; a.y = s.y; a.vx = s.vx; a.vy = s.vy; a.grounded = s.grounded; a.face = s.face;
        view.events(a, ev);
      }
      a.look = lookRef.current;
      view.update(dt);
      view.render();
      raf = requestAnimationFrame(loop);
    };
    view.snapCamera();
    raf = requestAnimationFrame(loop);
    return () => { cancelAnimationFrame(raf); view.destroy(); };
  }, [theme]);

  return <div ref={ref} className="look-preview" style={{ height }} />;
}
