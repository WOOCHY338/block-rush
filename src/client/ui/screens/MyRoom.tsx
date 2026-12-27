// My Room: decorate a small pixel room with owned furniture, wallpaper and floor. Other
// players can visit it from a profile and leave one heart per day.
import { useEffect, useRef, useState } from 'react';
import { Btn, Icon, TopBar, Modal, useCompact } from '../common.tsx';
import { useApp, go, back, toast, errText, setMe } from '../../state/app.ts';
import { ITEMS, getItem, ROOM_W, ROOM_H, ROOM_FLOOR_ROW, type RoomLayout, type PlacedItem, type Look } from '../../../shared/cosmetics.ts';
import type { PublicProfile } from '../../../shared/profile.ts';
import { drawRoomBackground, getFurnitureSprite, itemIconURL } from '../../game/art/items.ts';
import { getCharFrame, CHAR_ANIM_FRAMES, CHAR_ANIM_FPS, type CharAnim } from '../../game/art/character.ts';
import { isTouchDevice } from '../../game/input.ts';
import { audio } from '../../game/audio/audio.ts';

const CELL = 16;
const PW = ROOM_W * CELL, PH = ROOM_H * CELL;
const MAX_ITEMS = 40;

function order(id: string) {
  const it = getItem(id);
  return it?.layer === 'wall' ? 0 : id === 'r_rug' ? 1 : 2;
}

function placeAt(id: string, cx: number, cy: number): PlacedItem | null {
  const it = getItem(id);
  if (!it?.size) return null;
  const [w, h] = it.size;
  const x = Math.max(0, Math.min(ROOM_W - w, cx - Math.floor((w - 1) / 2)));
  const y = it.layer === 'floor'
    ? Math.max(0, ROOM_FLOOR_ROW + 1 - h)
    : Math.max(0, Math.min(ROOM_FLOOR_ROW - h, cy - Math.floor((h - 1) / 2)));
  return { id, x, y };
}

/** The live room canvas: furniture + the owner's character wandering around. */
function RoomCanvas({ room, look, editing, selected, ghost, onCell, onPointer }: {
  room: RoomLayout; look: Look; editing: boolean; selected: number; ghost: PlacedItem | null;
  onCell?: (cx: number, cy: number, kind: 'down' | 'move' | 'up') => void;
  onPointer?: (inside: boolean) => void;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const cv = useRef<HTMLCanvasElement>(null);
  const [scale, setScale] = useState(3);
  const compact = useCompact();
  const st = useRef({ room, look, editing, selected, ghost });
  st.current = { room, look, editing, selected, ghost };

  useEffect(() => {
    const el = wrap.current!;
    const ro = new ResizeObserver(() => {
      const r = el.getBoundingClientRect();
      if (compact) { // small screens: largest size that still maps to whole device pixels
        const d = Math.max(1, window.devicePixelRatio || 1);
        setScale(Math.max(1, Math.floor(Math.min(r.width / PW, r.height / PH) * d + 0.02) / d));
      } else setScale(Math.max(1, Math.floor(Math.min((r.width - 8) / PW, (r.height - 8) / PH))));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [compact]);

  useEffect(() => {
    const c = cv.current!;
    const g = c.getContext('2d')!;
    let raf = 0;
    const t0 = performance.now();
    // character wander state
    let x = PW / 2, target = PW / 2, wait = 1, face = 1, last = t0;
    const loop = (now: number) => {
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      const t = (now - t0) / 1000;
      const s = st.current;
      g.imageSmoothingEnabled = false;
      drawRoomBackground(g, s.room.wallpaper, s.room.floor);
      const items = s.room.items.map((p, i) => ({ p, i })).sort((a, b) => order(a.p.id) - order(b.p.id) || a.p.y - b.p.y);
      for (const { p, i } of items) {
        const spr = getFurnitureSprite(p.id);
        if (p.flip) { g.save(); g.translate(p.x * CELL + spr.width, p.y * CELL); g.scale(-1, 1); g.drawImage(spr, 0, 0); g.restore(); }
        else g.drawImage(spr, p.x * CELL, p.y * CELL);
        if (s.editing && i === s.selected) {
          const it = getItem(p.id)!;
          const [w, h] = it.size!;
          g.strokeStyle = '#ffd65c';
          g.lineWidth = 1;
          const dash = Math.floor(t * 6) % 2;
          g.setLineDash([2, 2]); g.lineDashOffset = dash * 2;
          g.strokeRect(p.x * CELL + 0.5, p.y * CELL + 0.5, w * CELL - 1, h * CELL - 1);
          g.setLineDash([]);
        }
      }
      // wandering character
      if (wait > 0) { wait -= dt; if (wait <= 0) target = 12 + Math.random() * (PW - 24); }
      else {
        const d = target - x;
        face = d >= 0 ? 1 : -1;
        x += Math.sign(d) * Math.min(Math.abs(d), dt * 34);
        if (Math.abs(d) < 1) wait = 1.5 + Math.random() * 3;
      }
      const anim: CharAnim = wait > 0 ? 'idle' : 'run';
      const f = Math.floor(t * CHAR_ANIM_FPS[anim] * (anim === 'run' ? 0.6 : 1)) % CHAR_ANIM_FRAMES[anim];
      const fr = getCharFrame(s.look, anim, f);
      const fx = Math.round(x - 12), fy = (ROOM_FLOOR_ROW + 1) * CELL + 3 - 24;
      g.globalAlpha = 0.25; g.fillStyle = '#000'; g.fillRect(fx + 6, fy + 23, 12, 2); g.globalAlpha = 1;
      if (face < 0) { g.save(); g.translate(fx + 24, fy); g.scale(-1, 1); g.drawImage(fr, 0, 0); g.restore(); }
      else g.drawImage(fr, fx, fy);
      // placement ghost
      if (s.editing && s.ghost) {
        const spr = getFurnitureSprite(s.ghost.id);
        g.globalAlpha = 0.6 + Math.sin(t * 6) * 0.15;
        g.drawImage(spr, s.ghost.x * CELL, s.ghost.y * CELL);
        g.globalAlpha = 1;
      }
      if (s.editing) {
        g.fillStyle = 'rgba(255,255,255,0.06)';
        for (let i = 1; i < ROOM_W; i++) g.fillRect(i * CELL, 0, 1, PH);
        for (let j = 1; j < ROOM_H; j++) g.fillRect(0, j * CELL, PW, 1);
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, []);

  const cell = (e: React.PointerEvent) => {
    const r = cv.current!.getBoundingClientRect();
    return { cx: Math.floor(((e.clientX - r.left) / r.width) * ROOM_W), cy: Math.floor(((e.clientY - r.top) / r.height) * ROOM_H) };
  };

  return (
    <div ref={wrap} className={'room-view px sunk' + (editing ? ' editing' : '')} style={{ flex: 1, minWidth: 0 }}>
      <canvas
        ref={cv}
        width={PW}
        height={PH}
        style={{ width: PW * scale, height: PH * scale, imageRendering: 'pixelated', touchAction: editing ? 'none' : 'manipulation' }}
        onPointerDown={(e) => { (e.target as HTMLElement).setPointerCapture(e.pointerId); const c = cell(e); onCell?.(c.cx, c.cy, 'down'); }}
        onPointerMove={(e) => { const c = cell(e); onCell?.(c.cx, c.cy, 'move'); }}
        onPointerUp={(e) => { const c = cell(e); onCell?.(c.cx, c.cy, 'up'); }}
        onPointerEnter={() => onPointer?.(true)}
        onPointerLeave={() => onPointer?.(false)}
      />
    </div>
  );
}

export function MyRoom({ userId }: { userId?: string }) {
  const me = useApp((s) => s.me);
  const backend = useApp((s) => s.backend);
  const own = !userId || userId === me?.profile.id;
  if (!me || !backend) return <div className="screen"><TopBar title="마이룸" icon="room" /></div>;
  return own ? <OwnRoom /> : <VisitRoom userId={userId!} />;
}

function VisitRoom({ userId }: { userId: string }) {
  const backend = useApp((s) => s.backend)!;
  const [user, setUser] = useState<PublicProfile | null>(null);
  const [hearts, setHearts] = useState(0);
  const [sent, setSent] = useState(false);
  useEffect(() => {
    backend.user(userId).then((r) => { setUser(r.user); setHearts(r.user.roomHearts); }).catch((e) => toast(errText(e), 'bad'));
  }, [userId]);
  const heart = async () => {
    try {
      const h = await backend.heart(userId);
      setHearts(h); setSent(true);
      audio.play('coin');
      toast('하트를 보냈어요!', 'good');
    } catch (e) { toast(errText(e), 'bad'); setSent(true); }
  };
  return (
    <div className="screen">
      <TopBar title={user ? `${user.nickname}의 방` : '방 구경'} icon="room" />
      <div className="content col" style={{ flex: 1, minHeight: 0 }}>
        {user ? (
          <>
            <div className="row room-tools">
              <span className="chip"><Icon name="heart" tint="#ff6475" />{hearts}</span>
              <span className="small muted">Lv.{user.level} · 가구 {user.room.items.length}개</span>
              <div className="grow" />
              <Btn icon="profile" onClick={() => go({ name: 'profile', userId })}>프로필</Btn>
              <Btn variant="danger" icon="heart" iconTint="#2a0a10" disabled={sent} onClick={() => void heart()}>{sent ? '오늘 하트 보냄' : '하트 보내기'}</Btn>
            </div>
            <div style={{ flex: 1, minHeight: 0, display: 'flex' }}>
              <div style={{ flex: 1, display: 'flex' }}>
                <RoomCanvas room={user.room} look={user.look} editing={false} selected={-1} ghost={null} />
              </div>
            </div>
          </>
        ) : <div className="muted">불러오는 중...</div>}
      </div>
    </div>
  );
}

function OwnRoom() {
  const me = useApp((s) => s.me)!;
  const backend = useApp((s) => s.backend)!;
  const [room, setRoom] = useState<RoomLayout>(() => structuredClone(me.profile.room));
  const [editing, setEditing] = useState(false);
  const [pick, setPick] = useState<string | null>(null);
  const [selected, setSelected] = useState(-1);
  const [ghost, setGhost] = useState<PlacedItem | null>(null);
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<'furniture' | 'wallpaper' | 'floor'>('furniture');
  const [leave, setLeave] = useState(false);
  const touch = isTouchDevice();
  const drag = useRef<{ i: number; ox: number; oy: number; moved: boolean } | null>(null);
  const dirty = JSON.stringify(room) !== JSON.stringify(me.profile.room);

  const owned = me.profile.owned;
  const used = (id: string) => room.items.filter((p) => p.id === id).length;
  const left = (id: string) => (owned[id] ?? 0) - used(id);
  const furniture = ITEMS.filter((i) => i.slot === 'furniture' && (owned[i.id] ?? 0) > 0);
  const surfaces = ITEMS.filter((i) => i.slot === tab && (owned[i.id] ?? 0) > 0);

  const hit = (cx: number, cy: number) => {
    const idx = room.items.map((p, i) => ({ p, i })).sort((a, b) => order(b.p.id) - order(a.p.id) || b.p.y - a.p.y);
    for (const { p, i } of idx) {
      const s = getItem(p.id)?.size;
      if (s && cx >= p.x && cx < p.x + s[0] && cy >= p.y && cy < p.y + s[1]) return i;
    }
    return -1;
  };

  const onCell = (cx: number, cy: number, kind: 'down' | 'move' | 'up') => {
    if (!editing) return;
    if (pick) {
      const g = placeAt(pick, cx, cy);
      if (kind === 'move') setGhost(g);
      if (kind === 'down' && g) {
        if (room.items.length >= MAX_ITEMS) { toast(`가구는 ${MAX_ITEMS}개까지 놓을 수 있어요.`, 'bad'); return; }
        if (left(pick) <= 0) { toast('남은 가구가 없어요. 상점에서 더 살 수 있어요.', 'bad'); return; }
        setRoom((r) => ({ ...r, items: [...r.items, g] }));
        setSelected(room.items.length);
        audio.play('place');
        if (left(pick) - 1 <= 0) { setPick(null); setGhost(null); }
      }
      return;
    }
    if (kind === 'down') {
      const i = hit(cx, cy);
      setSelected(i);
      if (i >= 0) { drag.current = { i, ox: cx - room.items[i].x, oy: cy - room.items[i].y, moved: false }; audio.play('click', { vol: 0.5 }); }
    } else if (kind === 'move' && drag.current) {
      const d = drag.current;
      const p = room.items[d.i];
      const it = getItem(p.id)!;
      const np = placeAt(p.id, cx - d.ox + Math.floor((it.size![0] - 1) / 2), cy - d.oy + Math.floor((it.size![1] - 1) / 2));
      if (np && (np.x !== p.x || np.y !== p.y)) {
        d.moved = true;
        setRoom((r) => ({ ...r, items: r.items.map((q, k) => (k === d.i ? { ...q, x: np.x, y: np.y } : q)) }));
      }
    } else if (kind === 'up') {
      if (drag.current?.moved) audio.play('place', { pitch: 0.9 });
      drag.current = null;
    }
  };

  const removeSel = () => {
    if (selected < 0) return;
    setRoom((r) => ({ ...r, items: r.items.filter((_, k) => k !== selected) }));
    setSelected(-1);
    audio.play('erase');
  };
  const flipSel = () => {
    if (selected < 0) return;
    setRoom((r) => ({ ...r, items: r.items.map((q, k) => (k === selected ? { ...q, flip: !q.flip } : q)) }));
  };

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (!editing) return;
      if (e.code === 'Delete' || e.code === 'Backspace') removeSel();
      else if (e.code === 'KeyF') flipSel();
      else if (e.code === 'Escape') { setPick(null); setGhost(null); setSelected(-1); }
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  });

  const save = async () => {
    setBusy(true);
    try {
      const m = await backend.saveRoom(room);
      setMe(m);
      setRoom(structuredClone(m.profile.room));
      setEditing(false); setPick(null); setGhost(null); setSelected(-1);
      audio.play('ready');
      toast('방을 저장했어요.', 'good');
    } catch (e) { toast(errText(e), 'bad'); } finally { setBusy(false); }
  };

  const cancel = () => { setRoom(structuredClone(me.profile.room)); setEditing(false); setPick(null); setGhost(null); setSelected(-1); };

  return (
    <div className="screen">
      <TopBar title="마이룸" icon="room" onBack={() => { if (dirty) setLeave(true); else back(); }}
        right={<Btn size="sm" icon="shop" onClick={() => go({ name: 'shop' })} aria-label="상점"><span className="hide-sm">상점</span></Btn>} />
      <div className="myroom">
        <div className={'col myroom-main' + (editing ? ' editing' : '')}>
          <div className="row room-tools">
            <span className="chip"><Icon name="heart" tint="#ff6475" />받은 하트 {me.profile.roomHearts}</span>
            <span className="small muted cnt">가구 {room.items.length}/{MAX_ITEMS}</span>
            <div className="grow" />
            {editing ? (
              <>
                {selected >= 0 && <Btn size="sm" icon="refresh" onClick={flipSel}>{touch ? '뒤집기' : '뒤집기 (F)'}</Btn>}
                {selected >= 0 && <Btn size="sm" variant="danger" icon="trash" onClick={removeSel}>{touch ? '치우기' : '치우기 (Del)'}</Btn>}
                <Btn size="sm" onClick={cancel}>취소</Btn>
                <Btn size="sm" variant="primary" icon="save" disabled={busy || !dirty} onClick={() => void save()}>저장</Btn>
              </>
            ) : <Btn size="sm" variant="primary" icon="brush" onClick={() => setEditing(true)}>꾸미기</Btn>}
          </div>
          <div style={{ flex: 1, minHeight: 0, display: 'flex' }}>
            <div style={{ flex: 1, display: 'flex' }}>
              <RoomCanvas room={room} look={me.profile.look} editing={editing} selected={selected} ghost={pick ? ghost : null}
                onCell={onCell} onPointer={(inside) => { if (!inside) setGhost(null); }} />
            </div>
          </div>
          {editing && <div className="small muted">{touch
            ? (pick ? '방을 눌러 가구를 놓으세요.' : '가구를 끌어서 옮기세요. 누르면 뒤집거나 치울 수 있어요.')
            : (pick ? '방을 눌러 가구를 놓으세요. Esc로 취소.' : '가구를 끌어서 옮기고, 선택 후 F 뒤집기 · Del 치우기.')}</div>}
        </div>

        <div className="px col myroom-side">
          <div className="tabs">
            {(['furniture', 'wallpaper', 'floor'] as const).map((t) => (
              <button key={t} className={'tab' + (tab === t ? ' on' : '')} onClick={() => setTab(t)}>{t === 'furniture' ? '가구' : t === 'wallpaper' ? '벽지' : '바닥'}</button>
            ))}
          </div>
          {!editing && <div className="small muted">'꾸미기'를 누르면 가구를 배치할 수 있어요.</div>}
          <div className="myroom-list">
            {tab === 'furniture' ? (
              furniture.length === 0 ? (
                <div className="col" style={{ alignItems: 'center', padding: 20, gap: 10 }}>
                  <span className="muted small" style={{ textAlign: 'center' }}>아직 가구가 없어요.<br />레이스와 출석으로 코인을 모아 상점에서 사보세요.</span>
                  <Btn size="sm" variant="gold" icon="shop" onClick={() => { sessionStorage.setItem('br.shopTab', 'furniture'); go({ name: 'shop' }); }}>가구 사러 가기</Btn>
                </div>
              ) : (
                <div className="item-grid" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(96px, 1fr))' }}>
                  {furniture.map((it) => (
                    <button key={it.id} disabled={!editing} className={'item px' + (pick === it.id ? ' sel' : '')} style={{ opacity: editing && left(it.id) <= 0 ? 0.45 : 1 }}
                      onClick={() => { if (left(it.id) <= 0) { toast('모두 배치했어요.'); return; } setPick(pick === it.id ? null : it.id); setSelected(-1); audio.play('click', { vol: 0.5 }); }}>
                      <img className="ic" src={itemIconURL(it.id, 2)} alt="" draggable={false} />
                      <span className="small ellipsis" style={{ maxWidth: '100%' }}>{it.name}</span>
                      <span className="small muted">{left(it.id)}/{owned[it.id]}</span>
                    </button>
                  ))}
                </div>
              )
            ) : (
              <div className="item-grid" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(96px, 1fr))' }}>
                {surfaces.map((it) => (
                  <button key={it.id} disabled={!editing} className={'item px' + (room[tab] === it.id ? ' sel' : '')}
                    onClick={() => { setRoom((r) => ({ ...r, [tab]: it.id })); audio.play('place'); }}>
                    <img className="ic" src={itemIconURL(it.id, 2)} alt="" draggable={false} />
                    <span className="small ellipsis" style={{ maxWidth: '100%' }}>{it.name}</span>
                  </button>
                ))}
                <button className="item px" onClick={() => { sessionStorage.setItem('br.shopTab', 'room'); go({ name: 'shop' }); }}>
                  <Icon name="shop" scale={3} />
                  <span className="small">더 사기</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
      {leave && (
        <Modal title="저장하지 않은 변경" icon="save" onClose={() => setLeave(false)} width={360}
          foot={<><Btn onClick={() => { setLeave(false); cancel(); back(); }}>저장 안 함</Btn><Btn variant="primary" icon="save" onClick={async () => { await save(); setLeave(false); back(); }}>저장</Btn></>}>
          <p>방 배치를 저장할까요?</p>
        </Modal>
      )}
    </div>
  );
}
