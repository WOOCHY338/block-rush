// Watch the recorded run of a map's top 3.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Btn, OfficialMark, fmtMs } from '../common.tsx';
import { GameHost } from '../game/GameHost.tsx';
import { raceClass } from '../../game/input.ts';
import { KeyViewer } from '../game/KeyViewer.tsx';
import { useApp, go, back, toast, errText } from '../../state/app.ts';
import { settings } from '../../state/settings.ts';
import type { MapFull } from '../../../shared/protocol.ts';
import { REPLAY_RANKS, type RecordRow } from '../../net/backend.ts';
import { defaultLook } from '../../../shared/cosmetics.ts';
import { TICK_MS } from '../../../shared/physics.ts';
import { Level } from '../../../shared/map.ts';
import { GameView } from '../../game/view.ts';
import { ReplayPlayer } from '../../game/replay.ts';
import { audio } from '../../game/audio/audio.ts';

export function ReplayScreen({ id, userId }: { id: string; userId: string }) {
  const backend = useApp((s) => s.backend);
  const keys = useSyncExternalStore(settings.subscribe, settings.get).keys;
  const [map, setMap] = useState<MapFull | null>(null);
  const [records, setRecords] = useState<RecordRow[]>([]);
  const [paused, setPaused] = useState(false);
  const [ended, setEnded] = useState(false);
  const [speed, setSpeed] = useState(1);
  const player = useRef<ReplayPlayer | null>(null);
  const timeRef = useRef<HTMLSpanElement>(null);
  const barRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!backend) return;
    let gone = false;
    backend.getMap(id).then((r) => {
      if (gone) return;
      if (!r.records.some((x) => x.userId === userId && x.inputs)) { toast('볼 수 있는 리플레이가 없어요. 순위가 바뀌었을 수 있어요.', 'bad'); back(); return; }
      setRecords(r.records);
      setMap(r.map);
      audio.music(r.map.bgm);
    }).catch((e) => { if (!gone) { toast(errText(e), 'bad'); back(); } });
    return () => { gone = true; audio.music('menu'); };
  }, [backend, id, userId]);

  const seek = (tick: number) => { player.current?.seek(tick); setEnded(false); };
  const toggle = () => {
    const p = player.current;
    if (!p) return;
    if (p.ended) { seek(0); p.paused = false; } else p.paused = !p.paused;
    setPaused(p.paused);
  };

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      const p = player.current;
      if (e.code === 'Escape') back();
      else if (!p) return;
      else if (e.code === 'Space') {
        e.preventDefault();
        (document.activeElement as HTMLElement | null)?.blur?.(); // or the focused button is pressed too
        if (!e.repeat) toggle();
      } else if (e.code === 'KeyR' && !e.repeat) seek(0);
      else if (e.code === 'ArrowLeft' || e.code === 'ArrowRight') {
        e.preventDefault();
        seek(p.tick + (e.code === 'ArrowLeft' ? -120 : 120));
      }
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, []);

  const rec = records.find((r) => r.userId === userId);
  if (!map || !rec?.inputs) return <div className={raceClass()} />;

  return (
    <div className={raceClass() + ' replay'}>
      <GameHost
        create={(el) => {
          const level = new Level(map.data);
          const view = new GameView(el, level, map.theme);
          const p = new ReplayPlayer(view, level, { userId, nickname: rec.nickname, look: rec.look ?? defaultLook(0), ms: rec.ms, inputs: rec.inputs! }, map.airJumps, map.dashes ?? 0);
          player.current = p;
          return { view, frame: (dt) => p.frame(dt), destroy: () => { player.current = null; } };
        }}
        onFrame={() => {
          const p = player.current;
          if (!p) return;
          if (timeRef.current) timeRef.current.textContent = fmtMs(Math.round(p.tick * TICK_MS));
          if (barRef.current) barRef.current.value = String(p.tick);
          if (p.ended !== ended) setEnded(p.ended);
        }}
      />
      <div className="hud">
        <div className="hud-top">
          <div className="hud-box hud-map">
            <span className="n">{records.indexOf(rec) + 1}위 {rec.nickname}<OfficialMark id={userId} /></span>
            <span className="small muted">{map.name} · 리플레이</span>
          </div>
          <div className="hud-box">
            <div className="small muted">기록</div>
            <span className="hud-time">{fmtMs(rec.ms)}</span>
          </div>
          <div className="grow" />
          {records.slice(0, REPLAY_RANKS).map((r, i) => r.inputs && (
            <Btn key={r.userId} size="sm" on={r.userId === userId} title={r.nickname} onClick={() => { if (r.userId !== userId) go({ name: 'replay', id, userId: r.userId }, { replace: true }); }}>{i + 1}위</Btn>
          ))}
          <Btn size="sm" variant="primary" icon="bolt" onClick={() => go({ name: 'solo', id, ghost: userId }, { replace: true })} aria-label="고스트 대결"><span className="lb">고스트 대결</span></Btn>
          <Btn size="sm" icon="close" onClick={() => back()} aria-label="나가기"><span className="lb">나가기</span></Btn>
        </div>
        {keys && <div className="keyviews above"><KeyViewer bits={() => player.current?.runner.bits() ?? 0} /></div>}
        <div className="replay-bar">
          <Btn size="sm" icon={ended ? 'refresh' : paused ? 'play' : undefined} onClick={toggle}>{ended ? '다시 보기' : paused ? '재생' : '일시정지'}</Btn>
          <span className="hud-time" style={{ fontSize: 14 }} ref={timeRef}>00:00.00</span>
          <input ref={barRef} type="range" className="grow" min={0} max={player.current?.total ?? Math.ceil(rec.ms / TICK_MS)} defaultValue={0} aria-label="재생 위치" onChange={(e) => seek(Number(e.target.value))} />
          <div className="seg">{[0.5, 1, 2].map((v) => <Btn key={v} size="sm" on={speed === v} onClick={() => { setSpeed(v); if (player.current) player.current.speed = v; }}>{v}배</Btn>)}</div>
          <Btn size="sm" on={keys} onClick={() => settings.set({ keys: !keys })}>키뷰어</Btn>
        </div>
      </div>
    </div>
  );
}
