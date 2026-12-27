// Shared UI building blocks.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode, type ButtonHTMLAttributes } from 'react';
import { iconURL, type UiIcon } from '../game/art/icons.ts';
import { portraitURL, renderPortrait, type CharAnim, CHAR_ANIM_FRAMES, CHAR_ANIM_FPS } from '../game/art/character.ts';
import type { Look } from '../../shared/cosmetics.ts';
import { drawBackground } from '../game/art/world.ts';
import type { ThemeId } from '../../shared/tiles.ts';
import { THEMES } from '../../shared/tiles.ts';
import { audio, type Sfx } from '../game/audio/audio.ts';
import { back, useApp, go } from '../state/app.ts';
import { thumbURL } from '../game/thumb.ts';
import type { MapSummary } from '../../shared/protocol.ts';
import { levelFromXp } from '../../shared/cosmetics.ts';
import { isOfficialAccount } from '../../shared/official.ts';

export function useMedia(query: string): boolean {
  const sub = useCallback((f: () => void) => {
    const m = matchMedia(query);
    m.addEventListener('change', f);
    return () => m.removeEventListener('change', f);
  }, [query]);
  return useSyncExternalStore(sub, () => matchMedia(query).matches);
}

/** Phone-sized layout (same condition as mobile-screens.css). */
export const useCompact = () => useMedia('(max-width: 980px), (max-height: 500px) and (pointer: coarse)');

export function Icon({ name, scale = 2, tint, className }: { name: UiIcon; scale?: number; tint?: string; className?: string }) {
  return <img className={className} src={iconURL(name, scale, tint)} width={16 * scale} height={16 * scale} alt="" draggable={false} />;
}

/** Check mark after the nickname of an official account (nothing for everyone else). */
export function OfficialMark({ id, label }: { id: string | null | undefined; label?: boolean }) {
  if (!isOfficialAccount(id)) return null;
  return <span className={'mark-official' + (label ? ' wide' : '')} role="img" aria-label="공식 계정" title="BLOCK RUSH 공식 계정"><Icon name="check" scale={1} tint="#0b1626" />{label && '공식'}</span>;
}

type BtnProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'gold' | 'good' | 'danger' | 'ghost' | '';
  size?: 'sm' | 'lg' | '';
  icon?: UiIcon;
  iconTint?: string;
  sfx?: Sfx | null;
  block?: boolean;
  on?: boolean;
};

export function Btn({ variant = '', size = '', icon, iconTint, sfx = 'click', block, on, className = '', children, onClick, onMouseEnter, ...rest }: BtnProps) {
  const cls = ['btn', variant, size, block ? 'block' : '', on ? 'on' : '', !children && icon ? 'icon' : '', className].filter(Boolean).join(' ');
  const tint = iconTint ?? (variant === 'primary' || variant === 'gold' || variant === 'good' || variant === 'danger' || on ? '#0b1626' : undefined);
  return (
    <button
      className={cls}
      onClick={(e) => { if (sfx) audio.play(sfx); onClick?.(e); }}
      onMouseEnter={(e) => { if (!rest.disabled) audio.play('hover', { vol: 0.5 }); onMouseEnter?.(e); }}
      {...rest}
    >
      {icon && <Icon name={icon} tint={tint} />}
      {children}
    </button>
  );
}

export function Avatar({ look, scale = 3, anim = 'idle', animate = false, className }: { look: Look; scale?: number; anim?: CharAnim; animate?: boolean; className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (!animate) return;
    let raf = 0;
    const t0 = performance.now();
    const draw = () => {
      const c = ref.current;
      if (c) {
        const n = CHAR_ANIM_FRAMES[anim];
        const f = Math.floor(((performance.now() - t0) / 1000) * CHAR_ANIM_FPS[anim]) % n;
        const src = renderPortrait(look, scale, anim, f);
        const g = c.getContext('2d')!;
        g.clearRect(0, 0, c.width, c.height);
        g.drawImage(src, 0, 0);
      }
      raf = requestAnimationFrame(draw);
    };
    draw();
    return () => cancelAnimationFrame(raf);
  }, [animate, anim, look.color, look.hat, look.face, look.trail, scale]);
  if (animate) return <canvas ref={ref} className={className} width={24 * scale} height={24 * scale} />;
  return <img className={className} src={portraitURL(look, scale)} width={24 * scale} height={24 * scale} alt="" draggable={false} />;
}

export function Modal({ title, icon, onClose, children, foot, width }: { title: ReactNode; icon?: UiIcon; onClose?: () => void; children: ReactNode; foot?: ReactNode; width?: number }) {
  useEffect(() => {
    audio.play('open', { vol: 0.6 });
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose?.(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, []);
  return (
    <div className="modal-bg" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose?.(); }}>
      <div className="modal px" style={width ? { width: `min(${width}px, 100%)` } : undefined} role="dialog" aria-modal="true">
        <div className="modal-head">
          {icon && <Icon name={icon} />}
          <span className="grow">{title}</span>
          {onClose && <Btn variant="ghost" icon="close" onClick={onClose} aria-label="닫기" />}
        </div>
        <div className="modal-body">{children}</div>
        {foot && <div className="modal-foot">{foot}</div>}
      </div>
    </div>
  );
}

export function Diff({ d }: { d: number }) {
  return (
    <span className={`diff d${d}`} title={`난이도 ${d}`}>
      {[1, 2, 3, 4, 5].map((i) => <i key={i} className={i <= d ? 'on' : ''} />)}
    </span>
  );
}

export function fmtMs(ms: number | null | undefined): string {
  if (ms == null) return '--:--.--';
  const m = Math.floor(ms / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const cs = Math.floor((ms % 1000) / 10);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

export function fmtDate(t: number): string {
  const d = new Date(t);
  return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`;
}

export function fmtNum(n: number): string {
  return n >= 10000 ? (n / 1000).toFixed(1) + 'k' : String(n);
}

export function MapThumb({ map, className = 'thumb' }: { map: Pick<MapSummary, 'id' | 'theme' | 'thumbnail'> & { data?: unknown }; className?: string }) {
  const url = thumbURL(map.id, (map as { data?: never }).data ?? null, map.theme, map.thumbnail);
  return url ? <img className={className} src={url} alt="" draggable={false} /> : <div className={className} />;
}

/** Animated parallax background used behind menu screens. */
export function Backdrop({ theme }: { theme?: ThemeId }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [th] = useState<ThemeId>(() => theme ?? THEMES[Math.floor(Math.random() * THEMES.length)]);
  const use = theme ?? th;
  useEffect(() => {
    let raf = 0;
    let last = performance.now();
    let x = Math.random() * 2000;
    const c = ref.current!;
    const g = c.getContext('2d')!;
    const loop = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      x += dt * 14;
      const r = c.parentElement!.getBoundingClientRect();
      const scale = Math.max(2, Math.round(r.height / 260));
      const w = Math.ceil(r.width / scale), h = Math.ceil(r.height / scale);
      if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
      g.imageSmoothingEnabled = false;
      drawBackground(g, use, Math.floor(x), 0, w, h, now / 1000);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [use]);
  return <div className="backdrop"><canvas ref={ref} /></div>;
}

/** Pixel logo rendered from the pixel font at 1x and upscaled nearest-neighbour. */
export function Logo({ scale = 5 }: { scale?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let alive = true;
    document.fonts.load('12px Galmuri11').then(() => alive && setReady(true)).catch(() => setReady(true));
    return () => { alive = false; };
  }, []);
  useEffect(() => {
    if (!ready) return;
    const src = document.createElement('canvas');
    const W = 92, H = 22;
    src.width = W; src.height = H;
    const g = src.getContext('2d')!;
    g.font = 'bold 12px Galmuri11';
    g.textBaseline = 'top';
    const drawWord = (text: string, x: number, y: number, fill: string, shade: string) => {
      // hard outline + drop shadow, all on whole pixels
      g.fillStyle = '#0b0f19';
      for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1], [-1, -1], [1, -1], [-1, 1], [1, 1], [0, 2], [1, 2], [-1, 2]]) g.fillText(text, x + dx, y + dy);
      g.fillStyle = shade;
      g.fillText(text, x, y + 1);
      g.fillStyle = fill;
      g.fillText(text, x, y);
    };
    drawWord('BLOCK', 2, 1, '#55ddf5', '#2a8fb8');
    drawWord('RUSH', 48, 1, '#ffd65c', '#c98f2a');
    // threshold alpha to kill any anti-aliasing from the font rasteriser
    const img = g.getImageData(0, 0, W, H);
    for (let i = 3; i < img.data.length; i += 4) img.data[i] = img.data[i] > 110 ? 255 : 0;
    g.putImageData(img, 0, 0);
    const c = ref.current!;
    c.width = W * scale; c.height = H * scale;
    const cg = c.getContext('2d')!;
    cg.imageSmoothingEnabled = false;
    cg.drawImage(src, 0, 0, W * scale, H * scale);
  }, [ready, scale]);
  return <canvas ref={ref} className="logo" style={{ maxWidth: '100%' }} />;
}

export function TopBar({ title, icon, right, onBack }: { title: ReactNode; icon?: UiIcon; right?: ReactNode; onBack?: () => void }) {
  const me = useApp((s) => s.me);
  const conn = useApp((s) => s.conn);
  const mode = useApp((s) => s.backend?.mode);
  return (
    <div className="topbar">
      <Btn variant="ghost" icon="back" onClick={onBack ?? back} aria-label="뒤로" sfx="click" />
      <div className="title">{icon && <Icon name={icon} />}<span className="ttl">{title}</span></div>
      <div className="spacer" />
      {right}
      {me && (
        <>
          <span className="chip coin" title="코인"><Icon name="coin" />{me.profile.coins.toLocaleString()}</span>
          <button className="chip hide-sm" style={{ border: 0, cursor: 'pointer' }} onClick={() => go({ name: 'profile' })} title="프로필">
            <Avatar look={me.profile.look} scale={1} />
            <span>Lv.{levelFromXp(me.profile.xp).level}</span>
            <span className="ell" style={{ maxWidth: 90 }}>{me.profile.nickname}</span>
            <OfficialMark id={me.profile.id} />
          </button>
        </>
      )}
      <span className="chip" title={mode === 'offline' ? '오프라인 모드' : conn === 'online' ? '온라인' : '연결 중'}>
        <span className={'dot ' + (mode === 'offline' ? 'off' : conn === 'online' ? '' : 'wait')} />
        <span className="hide-sm">{mode === 'offline' ? '오프라인' : conn === 'online' ? '온라인' : '연결 중'}</span>
      </span>
    </div>
  );
}

export function useInterval(fn: () => void, ms: number) {
  const r = useRef(fn);
  r.current = fn;
  useEffect(() => {
    const t = setInterval(() => r.current(), ms);
    return () => clearInterval(t);
  }, [ms]);
}

export function Check({ on, onChange, children }: { on: boolean; onChange: (v: boolean) => void; children: ReactNode }) {
  return (
    <label className={'check' + (on ? ' on' : '')} onClick={(e) => { e.preventDefault(); audio.play('click'); onChange(!on); }}>
      <span className="box" />
      <span>{children}</span>
    </label>
  );
}
