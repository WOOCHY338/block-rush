// Map editor screen: palette + tools on the left, canvas in the middle, map settings / save /
// publish on the right, test play overlay that returns to the editor.
import { useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { Btn, Icon, Modal, Diff, fmtMs, Check } from '../common.tsx';
import { GameHost } from '../game/GameHost.tsx';
import { phoneUI, raceClass, touchShown } from '../../game/input.ts';
import { useApp, back, go, toast, errText, setMe, refreshMe } from '../../state/app.ts';
import { EditorCore, PALETTE_GROUPS, type Tool } from '../../editor/core.ts';
import { tileDef, THEMES, THEME_NAMES, BGMS, BGM_NAMES, DIFFICULTY_NAMES, T, type ThemeId } from '../../../shared/tiles.ts';
import { emptyMap, defaultSettings, sanitizeSettings, validateMapData, Level, MAP_LIMITS, NAME_MAX, type MapData, type MapSettings } from '../../../shared/map.ts';
import type { MapFull } from '../../../shared/protocol.ts';
import { getTileSprite } from '../../game/art/world.ts';
import { GameView } from '../../game/view.ts';
import { LocalRun } from '../../game/local.ts';
import { renderThumb } from '../../game/thumb.ts';
import { audio } from '../../game/audio/audio.ts';
import type { UiIcon } from '../../game/art/icons.ts';

const DRAFT_KEY = 'br.editor.draft';

const TOOLS: { id: Tool; icon: UiIcon; name: string; key: string }[] = [
  { id: 'brush', icon: 'brush', name: '그리기', key: 'B' },
  { id: 'rect', icon: 'rect', name: '사각형 채우기', key: 'R' },
  { id: 'eraser', icon: 'eraser', name: '지우개', key: 'E' },
  { id: 'select', icon: 'select', name: '선택 (Del 삭제, Ctrl+C/V)', key: 'V' },
  { id: 'mover', icon: 'bolt', name: '움직이는 발판', key: 'M' },
  { id: 'hand', icon: 'hand', name: '화면 이동 (Space 드래그)', key: 'H' },
];

const iconCache = new Map<string, string>();
function tileIcon(theme: ThemeId, id: number): string {
  const k = theme + ':' + id;
  let u = iconCache.get(k);
  if (u) return u;
  const spr = getTileSprite(theme, id, id === T.PLATFORM ? 0 : 0, 3);
  const c = document.createElement('canvas');
  c.width = 16; c.height = 16;
  const g = c.getContext('2d')!;
  if (spr) g.drawImage(spr, 0, 16 - spr.height);
  u = c.toDataURL();
  iconCache.set(k, u);
  return u;
}

interface Doc {
  id: string | null;
  status: 'draft' | 'published';
  isPublic: boolean;
  savedVersion: number;
  verified: { version: number; inputs: string; ms: number } | null;
}

export function EditorScreen({ id }: { id?: string | null }) {
  const backend = useApp((s) => s.backend);
  const me = useApp((s) => s.me);
  const [loaded, setLoaded] = useState<{ settings: MapSettings; data: MapData; doc: Doc } | null>(null);

  useEffect(() => {
    if (!backend) return;
    if (!id) {
      // restore an unsaved new map if there is one
      let restored: { settings: MapSettings; data: MapData } | null = null;
      try {
        const raw = localStorage.getItem(DRAFT_KEY);
        if (raw) {
          const j = JSON.parse(raw);
          const v = validateMapData(j.data, false);
          if (v.ok && v.map) restored = { settings: sanitizeSettings(j.settings), data: v.map };
        }
      } catch { /* ignore */ }
      const settings = restored?.settings ?? { ...defaultSettings(), name: '' };
      setLoaded({ settings, data: restored?.data ?? emptyMap(120, 24), doc: { id: null, status: 'draft', isPublic: true, savedVersion: -1, verified: null } });
      if (restored) toast('저장하지 않은 작업을 불러왔어요.');
      return;
    }
    backend.getMap(id).then(({ map }) => {
      if (map.authorId !== me?.profile.id) { toast('내가 만든 맵만 수정할 수 있어요.', 'bad'); back(); return; }
      setLoaded({
        settings: { name: map.name, description: map.description, difficulty: map.difficulty, theme: map.theme, bgm: map.bgm, airJumps: map.airJumps, dashes: (map as { dashes?: number }).dashes ?? 0 },
        data: map.data,
        doc: { id: map.id, status: map.status, isPublic: map.isPublic, savedVersion: 0, verified: null },
      });
    }).catch((e) => { toast(errText(e), 'bad'); back(); });
  }, [backend, id]);

  useEffect(() => { audio.music('none'); return () => audio.music('menu'); }, []);

  if (!loaded) return <div className={'editor' + (phoneUI() ? ' tc' : '')} />;
  return <EditorInner initial={loaded} />;
}

function EditorInner({ initial }: { initial: { settings: MapSettings; data: MapData; doc: Doc } }) {
  const backend = useApp((s) => s.backend)!;
  const me = useApp((s) => s.me)!;
  const canvasRef = useRef<HTMLDivElement>(null);
  const coreRef = useRef<EditorCore | null>(null);
  const [, redraw] = useReducer((x: number) => x + 1, 0);
  const [settings, setSettings] = useState<MapSettings>(initial.settings);
  const [doc, setDoc] = useState<Doc>(initial.doc);
  const [busy, setBusy] = useState<string | null>(null);
  const [test, setTest] = useState<null | { fromHere: { x: number; y: number } | null; data: MapData }>(null);
  const [modal, setModal] = useState<null | 'resize' | 'delete' | 'leave' | 'publish' | 'help'>(null);
  const [panel, setPanel] = useState(false);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const settingsVer = useRef(0);
  const docIdRef = useRef(doc.id);
  docIdRef.current = doc.id;

  // mount the editor core
  useEffect(() => {
    const el = canvasRef.current!;
    const core = new EditorCore(el, initial.data, initial.settings.theme, {
      change: () => redraw(),
      ui: () => redraw(),
    });
    coreRef.current = core;
    if (initial.doc.savedVersion === 0) initial.doc.savedVersion = core.version;
    let raf = 0, last = performance.now();
    const loop = (now: number) => {
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      if (!document.hidden) core.frame(dt);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    redraw();
    return () => { cancelAnimationFrame(raf); core.destroy(); coreRef.current = null; };
  }, []);

  const core = coreRef.current;
  const version = (core?.version ?? 0) * 1000 + settingsVer.current;
  const dirty = doc.savedVersion !== version;
  const verifiedNow = doc.verified && doc.verified.version === version;

  // autosave new (never saved) maps locally so a refresh doesn't lose work
  useEffect(() => {
    if (doc.id || !core) return;
    const t = setTimeout(() => {
      if (docIdRef.current) return;
      try { localStorage.setItem(DRAFT_KEY, JSON.stringify({ settings: settingsRef.current, data: core.data() })); } catch { /* quota */ }
    }, 600);
    return () => clearTimeout(t);
  }, [version, doc.id]);

  // warn before closing the tab with unsaved changes
  useEffect(() => {
    const h = (e: BeforeUnloadEvent) => { if (dirty && doc.id) { e.preventDefault(); e.returnValue = ''; } };
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, [dirty, doc.id]);

  // keyboard shortcuts owned by the screen
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (test || modal || (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT'))) return;
      if ((e.ctrlKey || e.metaKey) && e.code === 'KeyS') { e.preventDefault(); void save(); }
      else if (e.code === 'KeyT' && !e.ctrlKey && !e.metaKey) { e.preventDefault(); startTest(e.shiftKey); }
      else if (e.code === 'F1' || (e.key === '?' )) { e.preventDefault(); setModal('help'); }
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  });

  const upd = (p: Partial<MapSettings>) => {
    settingsVer.current++;
    const next = { ...settings, ...p };
    setSettings(next);
    if (p.theme && core) core.setTheme(p.theme);
  };

  const startTest = (fromHere: boolean) => {
    if (!core) return;
    const c = core.counts();
    if (!c.start) { toast('시작 지점을 먼저 배치하세요.', 'bad'); audio.play('error'); return; }
    if (!fromHere && !c.finish) toast('결승선이 없어요. 자유롭게 달려보세요.');
    const spawn = fromHere ? core.hoverSpawn() : null;
    if (fromHere && !spawn) { toast('마우스를 시작할 위치에 두고 Shift+T를 누르세요.'); return; }
    audio.play('open');
    setTest({ fromHere: spawn, data: core.data() });
  };

  const thumb = (): string | null => {
    if (!core) return null;
    try { return renderThumb(core.data(), settings.theme).toDataURL('image/png'); } catch { return null; }
  };

  const save = async (): Promise<string | null> => {
    if (!core || busy) return doc.id;
    const s = sanitizeSettings({ ...settings, name: settings.name.trim() || '이름 없는 맵' });
    const v = validateMapData(core.data(), false);
    if (!v.ok || !v.map) { toast(v.errors[0] ?? '맵 데이터 오류', 'bad'); audio.play('error'); return null; }
    setBusy('save');
    try {
      let m: MapFull;
      if (doc.id) m = await backend.updateMap(doc.id, s, v.map!, thumb());
      else {
        m = await backend.createMap(s, v.map!, thumb());
        docIdRef.current = m.id;
        localStorage.removeItem(DRAFT_KEY);
      }
      if (!settings.name.trim()) setSettings(s);
      setDoc((d) => ({ ...d, id: m.id, status: m.status, isPublic: m.isPublic, savedVersion: version }));
      toast(m.status === 'published' ? '저장했어요. 공개 맵에 바로 반영돼요.' : '임시저장했어요.', 'good');
      audio.play('ready');
      return m.id;
    } catch (e) {
      toast(errText(e), 'bad');
      return null;
    } finally {
      setBusy(null);
    }
  };

  const publish = async () => {
    if (!core) return;
    if (!settings.name.trim()) { toast('출시하려면 맵 이름을 정해주세요.', 'bad'); setPanel(true); return; }
    const v = validateMapData(core.data(), true);
    if (!v.ok) { toast(v.errors[0] ?? '맵을 확인하세요', 'bad'); audio.play('error'); return; }
    if (!verifiedNow) { setModal('publish'); return; }
    const mid = dirty || !doc.id ? await save() : doc.id;
    if (!mid) return;
    setBusy('publish');
    try {
      const r = await backend.publish(mid, doc.verified!.inputs);
      setDoc((d) => ({ ...d, id: r.map.id, status: 'published', isPublic: r.map.isPublic }));
      void refreshMe();
      toast(r.firstPublish ? '맵을 출시했어요! 이제 모두가 플레이할 수 있어요.' : '출시 상태로 업데이트했어요.', 'good');
      audio.play('levelup');
    } catch (e) {
      toast(errText(e), 'bad');
    } finally {
      setBusy(null);
    }
  };

  const unpublish = async () => {
    if (!doc.id) return;
    setBusy('publish');
    try {
      const m = await backend.unpublish(doc.id);
      setDoc((d) => ({ ...d, status: m.status }));
      toast('임시저장 상태로 되돌렸어요.');
    } catch (e) { toast(errText(e), 'bad'); } finally { setBusy(null); }
  };

  const toggleVisibility = async () => {
    if (!doc.id) { setDoc((d) => ({ ...d, isPublic: !d.isPublic })); return; }
    try {
      const m = await backend.setVisibility(doc.id, !doc.isPublic);
      setDoc((d) => ({ ...d, isPublic: m.isPublic }));
      toast(m.isPublic ? '맵 목록에 공개돼요.' : '비공개: 목록에 보이지 않지만 공방에서 내가 고를 수 있어요.');
    } catch (e) { toast(errText(e), 'bad'); }
  };

  const remove = async () => {
    if (!doc.id) { localStorage.removeItem(DRAFT_KEY); back(); return; }
    try {
      await backend.deleteMap(doc.id);
      toast('맵을 삭제했어요.');
      back();
    } catch (e) { toast(errText(e), 'bad'); }
  };

  const leave = () => {
    if (dirty && doc.id) { setModal('leave'); return; }
    back();
  };

  const counts = core?.counts() ?? { start: 0, finish: 0, cp: 0, movers: 0 };
  const selMover = core && core.selMover >= 0 ? core.movers[core.selMover] : null;
  const phone = phoneUI();
  const statusLabel = doc.status === 'published' ? '출시됨' : doc.id ? '임시저장' : '새 맵';

  return (
    <div className={'editor' + (phone ? ' tc' : '')}>
      <div className="ed-top">
        <Btn size="sm" variant="ghost" icon="back" onClick={leave}><span className="ed-lbl">나가기</span></Btn>
        <div className="ed-sep" />
        <div className="col ed-title" style={{ gap: 0, minWidth: 0, maxWidth: 260 }}>
          <b className="ellipsis">{settings.name.trim() || '이름 없는 맵'}</b>
          <span className="small muted">{statusLabel}{dirty ? ' · 저장 안 됨' : ''}{doc.status === 'published' ? '' : verifiedNow ? ' · 완주 확인됨' : ''}</span>
        </div>
        <div className="ed-sep" />
        <Btn size="sm" icon="undo" disabled={!core?.canUndo()} onClick={() => core?.doUndo()} title="실행 취소 (Ctrl+Z)" />
        <Btn size="sm" icon="redo" disabled={!core?.canRedo()} onClick={() => core?.doRedo()} title="다시 실행 (Ctrl+Y)" />
        <div className="ed-sep" />
        <Btn size="sm" icon="zoom_out" onClick={() => core?.applyZoom(core.zoom - 1, null)} title="축소 (-)" />
        <span className="small ed-zoomlbl" style={{ width: 34, textAlign: 'center' }}>{core?.zoom ?? 2}x</span>
        <Btn size="sm" icon="zoom_in" onClick={() => core?.applyZoom(core.zoom + 1, null)} title="확대 (+)" />
        <Btn size="sm" icon="grid" on={core?.grid} onClick={() => { if (core) { core.grid = !core.grid; redraw(); } }} title="격자 (G)" />
        <div className="grow" />
        <Btn size="sm" icon="info" variant="ghost" onClick={() => setModal('help')} title={phone ? '도움말' : '단축키 (F1)'} />
        <Btn size="sm" icon="test" onClick={() => startTest(false)} title="처음부터 테스트 (T)"><span className="ed-lbl">테스트</span></Btn>
        <Btn size="sm" icon="save" disabled={!!busy} onClick={() => void save()} title="저장 (Ctrl+S)"><span className="ed-lbl">{busy === 'save' ? '저장 중' : '저장'}</span></Btn>
        {doc.status === 'published'
          ? <Btn size="sm" variant="primary" icon="upload" disabled={!!busy} onClick={() => void publish()} title="업데이트 출시"><span className="ed-lbl">업데이트 출시</span></Btn>
          : <Btn size="sm" variant="primary" icon="upload" disabled={!!busy} onClick={() => void publish()} title="출시하기"><span className="ed-lbl">출시하기</span></Btn>}
        <Btn size="sm" className="ed-panel-btn" title="맵 설정" icon="settings" on={panel} onClick={() => setPanel(!panel)} />
      </div>

      <div className="ed-left">
        <div className="label">도구</div>
        <div className="toolrow">
          {TOOLS.map((t) => (
            <Btn key={t.id} size="sm" icon={t.icon} on={core?.tool === t.id} title={`${t.name} (${t.key})`} onClick={() => { if (core) { core.tool = t.id; redraw(); } }} />
          ))}
        </div>
        {PALETTE_GROUPS.map((g) => (
          <div key={g.title} className="col" style={{ gap: 6 }}>
            <div className="label">{g.title}</div>
            <div className="palette">
              {g.ids.map((tid) => (
                <button
                  key={tid}
                  className={'pal' + (core?.tile === tid && (core.tool === 'brush' || core.tool === 'rect') ? ' on' : '')}
                  title={tileDef(tid)?.desc ? `${tileDef(tid)!.name} — ${tileDef(tid)!.desc}` : tileDef(tid)?.name}
                  onClick={() => {
                    if (!core) return;
                    core.tile = tid;
                    if (core.tool !== 'rect') core.tool = 'brush';
                    audio.play('click', { vol: 0.5 });
                    redraw();
                  }}
                >
                  <img src={tileIcon(settings.theme, tid)} alt="" draggable={false} style={{ imageRendering: 'pixelated' }} />
                </button>
              ))}
            </div>
          </div>
        ))}
        <div className="small muted ed-mouse" style={{ lineHeight: 1.6 }}>
          좌클릭 배치 · 우클릭 지우기<br />Alt+클릭 스포이드 · 휠 확대<br />Space+드래그 / 휠 클릭 이동
        </div>
      </div>

      <div className="ed-canvas" ref={canvasRef} />

      {phone && core && (core.sel || selMover || (core.tool === 'select' && core.clipboard)) && (
        <div className="ed-acts">
          {selMover
            ? <><Btn icon="settings" onClick={() => setPanel(true)}>발판 설정</Btn><Btn icon="trash" onClick={() => core.deleteSelection()}>삭제</Btn></>
            : <>
              {core.sel && <Btn onClick={() => { core.copySelection(); toast('복사했어요. 붙여넣을 칸을 누른 뒤 붙여넣기를 누르세요.'); redraw(); }}>복사</Btn>}
              {core.clipboard && <Btn onClick={() => core.paste()}>붙여넣기</Btn>}
              {core.sel && <Btn icon="trash" onClick={() => core.deleteSelection()}>삭제</Btn>}
              {core.sel && <Btn icon="close" aria-label="선택 해제" onClick={() => { core.sel = null; redraw(); }} />}
            </>}
        </div>
      )}

      <div className={'ed-right' + (panel ? ' show' : '')}>
        {selMover && core ? (
          <div className="col" style={{ gap: 8 }}>
            <div className="row"><b className="grow">움직이는 발판</b><Btn size="sm" variant="ghost" icon="close" onClick={() => { core.selMover = -1; redraw(); }} /></div>
            <div className="field"><label>방향</label>
              <div className="tabs sm">
                <button className={'tab' + (selMover.axis === 'x' ? ' on' : '')} onClick={() => core.updateMover(core.selMover, { axis: 'x' })}>좌우</button>
                <button className={'tab' + (selMover.axis === 'y' ? ' on' : '')} onClick={() => core.updateMover(core.selMover, { axis: 'y' })}>상하</button>
              </div>
            </div>
            <Stepper label="길이 (칸)" value={selMover.w} min={1} max={6} onChange={(v) => core.updateMover(core.selMover, { w: v })} />
            <Stepper label={selMover.axis === 'x' ? '이동 거리 (+오른쪽)' : '이동 거리 (+아래)'} value={selMover.dist} min={-16} max={16} onChange={(v) => core.updateMover(core.selMover, { dist: v === 0 ? (selMover.dist > 0 ? -1 : 1) : v })} />
            <Stepper label="속도" value={selMover.speed} min={1} max={8} onChange={(v) => core.updateMover(core.selMover, { speed: v })} />
            <Btn size="sm" variant="danger" icon="trash" onClick={() => core.deleteSelection()}>발판 삭제</Btn>
            <div className="small muted">발판을 드래그해서 옮길 수 있어요.</div>
          </div>
        ) : (
          <>
            <div className="field">
              <label>맵 이름</label>
              <input className="input" value={settings.name} maxLength={NAME_MAX} placeholder="이름 없는 맵" onChange={(e) => upd({ name: e.target.value })} />
            </div>
            <div className="field">
              <label>설명</label>
              <textarea className="input" value={settings.description} maxLength={200} placeholder="어떤 코스인가요?" onChange={(e) => upd({ description: e.target.value })} />
            </div>
            <div className="field">
              <label>난이도 · {DIFFICULTY_NAMES[settings.difficulty]}</label>
              <div className="row" style={{ gap: 4 }}>
                {[1, 2, 3, 4, 5].map((d) => (
                  <button key={d} className={'pal' + (settings.difficulty === d ? ' on' : '')} style={{ aspectRatio: 'auto', height: 30, flex: 1 }} onClick={() => upd({ difficulty: d })}><Diff d={d} /></button>
                ))}
              </div>
            </div>
            <div className="field">
              <label>테마</label>
              <select className="input" value={settings.theme} onChange={(e) => upd({ theme: e.target.value as ThemeId })}>
                {THEMES.map((t) => <option key={t} value={t}>{THEME_NAMES[t]}</option>)}
              </select>
            </div>
            <div className="field">
              <label>배경음악</label>
              <div className="row" style={{ gap: 4 }}>
                <select className="input grow" value={settings.bgm} onChange={(e) => upd({ bgm: e.target.value as MapSettings['bgm'] })}>
                  {BGMS.map((b) => <option key={b} value={b}>{BGM_NAMES[b]}</option>)}
                </select>
                <Btn size="sm" icon="music" title="미리 듣기" onClick={() => audio.music(settings.bgm)} />
                <Btn size="sm" icon="close" title="정지" onClick={() => audio.music('none')} />
              </div>
            </div>
            <Check on={settings.airJumps > 0} onChange={(v) => upd({ airJumps: v ? 1 : 0 })}>공중 점프 허용 (2단 점프)</Check>
            <Check on={(settings.dashes ?? 0) > 0} onChange={(v) => upd({ dashes: v ? 1 : 0 })}>러시 대시 허용 (Shift)</Check>
            <div className="field">
              <label>맵 크기 · {core?.w ?? 0} × {core?.h ?? 0} 칸</label>
              <Btn size="sm" icon="rect" onClick={() => setModal('resize')}>크기 변경</Btn>
            </div>
            <div className="px-in col" style={{ padding: 8, gap: 4 }}>
              <Req ok={counts.start === 1}>시작 지점 {counts.start}/1</Req>
              <Req ok={counts.finish > 0}>결승선 {counts.finish}개</Req>
              <Req ok={!!verifiedNow || doc.status === 'published'}>{verifiedNow ? `테스트 완주 ${fmtMs(doc.verified!.ms)}` : doc.status === 'published' ? '출시됨 (수정 후 재검증 필요)' : '처음부터 완주 테스트'}</Req>
              <span className="small muted">체크포인트 {counts.cp} · 움직이는 발판 {counts.movers}/{MAP_LIMITS.maxMovers}</span>
              {core?.warnings().map((w) => <span key={w} className="small ed-warn">⚠ {w}</span>)}
            </div>
            <div className="col" style={{ gap: 6 }}>
              <Btn size="sm" icon={doc.isPublic ? 'eye' : 'eye_off'} onClick={() => void toggleVisibility()}>{doc.isPublic ? '공개 맵' : '비공개 맵'}</Btn>
              {doc.status === 'published' && <Btn size="sm" icon="undo" disabled={!!busy} onClick={() => void unpublish()}>출시 취소 (임시저장으로)</Btn>}
              {doc.id && <Btn size="sm" icon="play" onClick={() => go({ name: 'map', id: doc.id! })}>맵 정보 보기</Btn>}
              <Btn size="sm" variant="danger" icon="trash" onClick={() => setModal('delete')}>{doc.id ? '맵 삭제' : '작업 버리기'}</Btn>
            </div>
          </>
        )}
      </div>

      <div className="ed-status">
        <span className="ed-xy">{core?.hover ? `X ${core.hover.tx}  Y ${core.hover.ty}` : '—'}</span>
        <span>{phone && core?.tool === 'select' ? '선택' : phone && core?.tool === 'hand' ? '화면 이동' : TOOLS.find((t) => t.id === core?.tool)?.name}</span>
        {(core?.tool === 'brush' || core?.tool === 'rect') && <span className="ed-tile">{tileDef(core.tile)?.name}{phone && tileDef(core.tile)?.desc ? ` · ${tileDef(core.tile)!.desc}` : ''}</span>}
        {core?.sel && <span>선택 {Math.abs(core.sel.x1 - core.sel.x0) + 1}×{Math.abs(core.sel.y1 - core.sel.y0) + 1}</span>}
        {!phone && <><div className="grow" />
        <span>T 테스트 · Shift+T 마우스 위치부터 · Ctrl+S 저장</span></>}
      </div>

      {test && (
        <TestPlay
          data={test.data}
          settings={settings}
          fromHere={test.fromHere}
          look={me.profile.look}
          name={me.profile.nickname}
          onClose={(verified) => {
            setTest(null);
            audio.music('none');
            if (verified) {
              setDoc((d) => ({ ...d, verified: { version, inputs: verified.inputs, ms: verified.ms } }));
            }
          }}
        />
      )}

      {modal === 'resize' && core && <ResizeModal w={core.w} h={core.h} onClose={() => setModal(null)} onApply={(w, h) => { core.resize(w, h); setModal(null); }} />}
      {modal === 'delete' && (
        <Modal title={doc.id ? '맵 삭제' : '작업 버리기'} icon="trash" onClose={() => setModal(null)} width={360}
          foot={<><Btn onClick={() => setModal(null)}>취소</Btn><Btn variant="danger" icon="trash" onClick={() => void remove()}>삭제</Btn></>}>
          <p>{doc.id ? '이 맵과 기록, 좋아요가 모두 삭제돼요. 되돌릴 수 없어요.' : '저장하지 않은 작업을 버릴까요?'}</p>
        </Modal>
      )}
      {modal === 'leave' && (
        <Modal title="저장하지 않은 변경" icon="save" onClose={() => setModal(null)} width={380}
          foot={<><Btn onClick={() => { setModal(null); back(); }}>저장 안 함</Btn><Btn variant="primary" icon="save" onClick={async () => { const ok = await save(); if (ok) back(); }}>저장하고 나가기</Btn></>}>
          <p>변경 사항을 저장할까요?</p>
        </Modal>
      )}
      {modal === 'publish' && (
        <Modal title="출시 전 완주 확인" icon="flag" onClose={() => setModal(null)} width={400}
          foot={<><Btn onClick={() => setModal(null)}>닫기</Btn><Btn variant="primary" icon="test" onClick={() => { setModal(null); startTest(false); }}>테스트 시작</Btn></>}>
          <p style={{ lineHeight: 1.6 }}>
            출시하려면 지금 상태의 맵을 <b>시작 지점부터 결승선까지 직접 완주</b>해야 해요.
            완주 기록은 서버에서 다시 재생해 검증되므로, 깰 수 없는 맵은 출시되지 않아요.
          </p>
        </Modal>
      )}
      {modal === 'help' && (
        <Modal title={phone ? '에디터 도움말' : '에디터 단축키'} icon="info" onClose={() => setModal(null)} width={420}>
          <div className="keys">
            {(phone ? [
              ['한 손가락', '배치 (끌면 연속 배치)'],
              ['두 손가락', '화면 이동 · 벌리거나 오므려 확대 / 축소'],
              ['선택 도구', '끌어서 고른 뒤 복사, 붙여넣기, 삭제'],
              ['움직이는 발판', '누르면 새로 놓고, 놓인 발판은 끌어서 옮겨요'],
              ['설정 버튼', '맵 이름, 테마, 크기, 공개 설정'],
              ['블록 설명', '블록을 고르면 아래 줄에 나와요'],
            ] : [
              ['B / R / E / V / M / H', '그리기 / 사각형 / 지우개 / 선택 / 움직이는 발판 / 이동'],
              ['좌클릭 · 드래그', '배치 (드래그로 연속 배치)'],
              ['우클릭 · 드래그', '지우기'],
              ['Alt + 클릭', '스포이드 (타일 집기)'],
              ['휠 · + / -', '확대 / 축소'],
              ['Space + 드래그 · 휠 클릭', '화면 이동'],
              ['WASD · 방향키', '화면 이동'],
              ['Ctrl+Z / Ctrl+Y', '실행 취소 / 다시 실행'],
              ['Ctrl+C / Ctrl+V', '선택 영역 복사 / 마우스 위치에 붙여넣기'],
              ['Delete', '선택 영역 / 발판 삭제'],
              ['G', '격자 표시'],
              ['T / Shift+T', '처음부터 테스트 / 마우스 위치부터 테스트'],
              ['Ctrl+S', '저장'],
              ['테스트: Shift / X / K', '러시 대시 (맵 설정에서 허용 시, 러시 오브로도 충전)'],
              ['기믹 타일', '팔레트에 마우스를 올리면 설명이 나와요'],
            ]).map(([k, v]) => (
              <div key={k} className="row" style={{ justifyContent: 'space-between', gap: 12, padding: '4px 0' }}>
                <span className="kbd">{k}</span><span className="small muted" style={{ textAlign: 'right' }}>{v}</span>
              </div>
            ))}
          </div>
        </Modal>
      )}
    </div>
  );
}

function Req({ ok, children }: { ok: boolean; children: React.ReactNode }) {
  return (
    <div className="row small" style={{ gap: 6 }}>
      <Icon name={ok ? 'check' : 'close'} tint={ok ? '#58E6A5' : '#9EADC4'} />
      <span style={{ color: ok ? 'var(--text)' : 'var(--text2)' }}>{children}</span>
    </div>
  );
}

function Stepper({ label, value, min, max, onChange }: { label: string; value: number; min: number; max: number; onChange: (v: number) => void }) {
  return (
    <div className="field">
      <label>{label}</label>
      <div className="row" style={{ gap: 4 }}>
        <Btn size="sm" disabled={value <= min} onClick={() => onChange(Math.max(min, value - 1))}>-</Btn>
        <span className="grow" style={{ textAlign: 'center' }}>{value}</span>
        <Btn size="sm" disabled={value >= max} onClick={() => onChange(Math.min(max, value + 1))}>+</Btn>
      </div>
    </div>
  );
}

function ResizeModal({ w, h, onClose, onApply }: { w: number; h: number; onClose: () => void; onApply: (w: number, h: number) => void }) {
  const [nw, setW] = useState(String(w));
  const [nh, setH] = useState(String(h));
  const W = Number(nw) | 0, H = Number(nh) | 0;
  const ok = W >= MAP_LIMITS.minW && W <= MAP_LIMITS.maxW && H >= MAP_LIMITS.minH && H <= MAP_LIMITS.maxH;
  const shrink = W < w || H < h;
  return (
    <Modal title="맵 크기" icon="rect" onClose={onClose} width={360}
      foot={<><Btn onClick={onClose}>취소</Btn><Btn variant="primary" disabled={!ok} onClick={() => onApply(W, H)}>적용</Btn></>}>
      <div className="row" style={{ gap: 10 }}>
        <div className="field grow"><label>가로 ({MAP_LIMITS.minW}–{MAP_LIMITS.maxW})</label><input className="input" type="number" value={nw} onChange={(e) => setW(e.target.value)} /></div>
        <div className="field grow"><label>세로 ({MAP_LIMITS.minH}–{MAP_LIMITS.maxH})</label><input className="input" type="number" value={nh} onChange={(e) => setH(e.target.value)} /></div>
      </div>
      <p className="small muted" style={{ marginTop: 10, lineHeight: 1.6 }}>
        바닥(왼쪽 아래) 기준으로 늘리거나 줄여요.{shrink && <><br /><span style={{ color: 'var(--bad)' }}>줄어든 영역의 블록은 지워져요. {phoneUI() ? '(실행 취소로 되돌릴 수 있어요)' : '(Ctrl+Z로 되돌리기 가능)'}</span></>}
      </p>
    </Modal>
  );
}

function TestPlay({ data, settings, fromHere, look, name, onClose }: {
  data: MapData; settings: MapSettings; fromHere: { x: number; y: number } | null; look: MePayloadLook; name: string;
  onClose: (verified: { inputs: string; ms: number } | null) => void;
}) {
  const runRef = useRef<LocalRun | null>(null);
  const timeRef = useRef<HTMLSpanElement>(null);
  const [done, setDone] = useState<null | { ms: number; valid: boolean; inputs: string }>(null);
  const level = useMemo(() => new Level(data), [data]);

  useEffect(() => {
    audio.music(settings.bgm);
    const k = (e: KeyboardEvent) => {
      if (e.code === 'Escape' || (e.code === 'KeyT' && !e.repeat && !e.shiftKey)) { e.preventDefault(); e.stopPropagation(); finish(); }
      else if (e.code === 'KeyR' && !e.repeat) { runRef.current?.reset(); setDone(null); }
    };
    window.addEventListener('keydown', k, true);
    return () => window.removeEventListener('keydown', k, true);
  });

  const finish = () => onClose(done && done.valid ? { inputs: done.inputs, ms: done.ms } : null);

  return (
    <div className={raceClass()} style={{ position: 'fixed', inset: 0, zIndex: 20 }}>
      <GameHost
        create={(el) => {
          const view = new GameView(el, level, settings.theme);
          const run = new LocalRun(view, level, {
            airJumps: settings.airJumps, dashes: settings.dashes ?? 0, look, name, countdown: false, startAt: fromHere,
            onFinish: (r) => {
              const ms = Math.round(r.ticks * (1000 / 60));
              setDone({ ms, valid: r.valid, inputs: r.inputs });
            },
          });
          runRef.current = run;
          return { view, input: run.input, frame: (dt) => run.frame(dt), destroy: () => run.destroy() };
        }}
        onFrame={() => { const r = runRef.current; if (r && timeRef.current) timeRef.current.textContent = fmtMs(r.elapsedMs()); }}
      />
      <div className="hud">
        <div className="hud-top">
          <div className="hud-box hud-map">
            <span className="n">테스트 플레이</span>
            <span className="small muted">{fromHere ? '선택한 위치부터 (출시 검증 안 됨)' : '처음부터 · 완주하면 출시 가능'}</span>
          </div>
          <div className="hud-box"><div className="small muted">기록</div><span className="hud-time" ref={timeRef}>00:00.00</span></div>
          <div className="grow" />
          <Btn size="sm" icon="refresh" onClick={() => { runRef.current?.reset(); setDone(null); }} aria-label="다시"><span className="lb">{touchShown() ? '다시' : '다시 (R)'}</span></Btn>
          <Btn size="sm" icon="editor" onClick={finish} aria-label="에디터로"><span className="lb">{touchShown() ? '에디터로' : '에디터로 (Esc)'}</span></Btn>
        </div>
        <div className="hud-bottom small"><span className="kbd">A</span><span className="kbd">D</span>이동 <span className="kbd">Space</span>점프 <span className="kbd">Shift</span>러시 대시 <span className="kbd">Esc</span>에디터로</div>
        {done && (
          <div className="modal-bg" style={{ background: 'rgba(5,7,13,0.5)' }}>
            <div className="px col" style={{ padding: 20, width: 320, gap: 12, alignItems: 'center' }}>
              <div className="banner" style={{ position: 'static', transform: 'none', padding: 0 }}><div className="big">완주!</div></div>
              <div className="hud-time" style={{ fontSize: 28 }}>{fmtMs(done.ms)}</div>
              <div className="small muted" style={{ textAlign: 'center' }}>{done.valid ? '완주 확인! 이제 이 맵을 출시할 수 있어요.' : '중간 위치에서 시작한 기록은 출시 검증에 쓰이지 않아요.'}</div>
              <div className="row" style={{ width: '100%' }}>
                <Btn className="grow" icon="refresh" onClick={() => { runRef.current?.reset(); setDone(null); }}>다시</Btn>
                <Btn className="grow" variant="primary" icon="editor" onClick={finish}>에디터로</Btn>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

type MePayloadLook = import('../../../shared/cosmetics.ts').Look;
