import { useEffect, useRef, useState } from 'react';
import { Btn, Icon, fmtMs } from '../common.tsx';
import { GameHost, tapProps, touchShown } from '../game/GameHost.tsx';
import { phoneUI, raceClass } from '../../game/input.ts';
import { StartDash } from '../game/StartDash.tsx';
import { KeyViewer } from '../game/KeyViewer.tsx';
import { settings } from '../../state/settings.ts';
import { defaultLook } from '../../../shared/cosmetics.ts';
import type { Recording } from '../../game/replay.ts';
import { useApp, go, back, toast, errText, setMe } from '../../state/app.ts';
import { note } from '../../state/track.ts';
import type { MapFull } from '../../../shared/protocol.ts';
import { Level } from '../../../shared/map.ts';
import { GameView } from '../../game/view.ts';
import { LocalRun, type RunStats } from '../../game/local.ts';
import { audio } from '../../game/audio/audio.ts';
import type { RunResult } from '../../net/backend.ts';

export function SoloScreen({ id, ghostId }: { id: string; ghostId?: string }) {
  const backend = useApp((s) => s.backend);
  const me = useApp((s) => s.me);
  const [map, setMap] = useState<MapFull | null>(null);
  const [best, setBest] = useState<number | null>(null);
  const [ghost, setGhost] = useState<Recording | null>(null);
  const runRef = useRef<LocalRun | null>(null);
  const [paused, setPaused] = useState(false);
  const [result, setResult] = useState<{ ms: number; stats: RunStats; server: RunResult | null; pending: boolean } | null>(null);
  const timeRef = useRef<HTMLSpanElement>(null);
  const deathRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!backend) return;
    backend.getMap(id).then((r) => {
      const g = ghostId ? r.records.find((x) => x.userId === ghostId && x.inputs) : undefined;
      if (g) setGhost({ userId: g.userId, nickname: g.nickname, look: g.look ?? defaultLook(0), ms: g.ms, inputs: g.inputs! });
      else if (ghostId) toast('고스트를 불러오지 못했어요. 순위가 바뀌었을 수 있어요.', 'bad');
      setMap(r.map);
      const mine = r.records.find((x) => x.userId === me?.profile.id);
      setBest(mine?.ms ?? null);
      void backend.play(id);
      audio.music(r.map.bgm);
    }).catch((e) => { toast(errText(e), 'bad'); back(); });
    return () => { audio.music('menu'); };
  }, [backend, id]);

  // Report progress counters if the player leaves without finishing (missions still count).
  useEffect(() => () => {
    const r = runRef.current;
    if (r && !r.finished && backend && (r.stats.jumps || r.stats.pads || r.stats.checkpoints)) {
      void backend.counters({ jumps: r.stats.jumps, pads: r.stats.pads, checkpoints: r.stats.checkpoints }).then(setMe).catch(() => undefined);
    }
  }, [backend]);

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.code === 'Escape' || e.code === 'KeyP') {
        if (result) return;
        const r = runRef.current;
        if (!r) return;
        r.paused = !r.paused;
        if (r.paused) r.input.clearTouch();
        setPaused(r.paused);
        audio.play('open', { vol: 0.5 });
      } else if (e.code === 'KeyR' && !e.repeat) {
        restart();
      }
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [result]);

  const pause = () => {
    const r = runRef.current;
    if (!r || result) return;
    r.paused = true;
    r.input.clearTouch();
    setPaused(true);
    audio.play('open', { vol: 0.5 });
  };

  const restart = () => {
    const r = runRef.current;
    if (!r) return;
    if (result) note(ghostId ? 'ghost' : 'solo', map?.id ?? id); // another run after a finish; mid-run restarts don't count
    (document.activeElement as HTMLElement | null)?.blur?.(); // or Enter / Space would press this button again
    r.reset();
    r.paused = false;
    setPaused(false);
    setResult(null);
  };

  if (!map || !me) return <div className={raceClass()} />;

  const onFinish = async (res: { inputs: string; ticks: number; stats: RunStats; valid: boolean }) => {
    const ms = Math.round(res.ticks * (1000 / 60));
    setResult({ ms, stats: res.stats, server: null, pending: true });
    note('clear', map.id);
    try {
      const r = await backend!.submitRun(map.id, res.inputs, { jumps: res.stats.jumps, pads: res.stats.pads, checkpoints: res.stats.checkpoints });
      setMe(r.me);
      if (r.personalBest && map.status === 'published') setBest(r.ms);
      setResult({ ms: r.ms, stats: res.stats, server: r, pending: false });
      if (r.reward?.coins) setTimeout(() => audio.play('coin'), 500);
    } catch (e) {
      setResult({ ms, stats: res.stats, server: null, pending: false });
      toast(errText(e), 'bad');
    }
  };

  return (
    <div className={raceClass()}>
      <GameHost
        create={(el) => {
          const level = new Level(map.data);
          const view = new GameView(el, level, map.theme);
          const run = new LocalRun(view, level, { airJumps: map.airJumps, dashes: (map as { dashes?: number }).dashes ?? 0, look: me.profile.look, name: me.profile.nickname, countdown: true, ghost, onFinish: (r) => void onFinish(r) });
          runRef.current = run;
          return { view, input: run.input, frame: (dt) => run.frame(dt), destroy: () => run.destroy() };
        }}
        onFrame={() => {
          const r = runRef.current;
          if (!r) return;
          if (timeRef.current) timeRef.current.textContent = fmtMs(r.elapsedMs());
          if (deathRef.current) deathRef.current.textContent = String(r.stats.deaths);
        }}
      />
      <div className="hud">
        <div className="hud-top">
          <div className="hud-box hud-map">
            <span className="n">{map.name}</span>
            <span className="small muted">{map.authorName} · {ghost ? '고스트 대결' : '혼자 달리기'}</span>
          </div>
          <div className="hud-box">
            <div className="small muted">기록</div>
            <span className="hud-time" ref={timeRef}>00:00.00</span>
          </div>
          {ghost && (
            <div className="hud-box hud-ghost">
              <div className="small muted ell" style={{ maxWidth: 110 }}>고스트 {ghost.nickname}</div>
              <span className="hud-time cyan" style={{ fontSize: 16 }}>{fmtMs(ghost.ms)}</span>
            </div>
          )}
          <div className="hud-box hud-best">
            <div className="small muted">내 최고</div>
            <span className="hud-time" style={{ fontSize: 16 }}>{fmtMs(best)}</span>
          </div>
          <div className="hud-box">
            <div className="small muted">사망</div>
            <span className="hud-time" style={{ fontSize: 16 }} ref={deathRef}>0</span>
          </div>
          <div className="grow" />
          <Btn size="sm" icon="refresh" {...tapProps(restart)} aria-label="다시"><span className="lb">{touchShown() ? '다시' : '다시 (R)'}</span></Btn>
          {phoneUI() && <Btn size="sm" className="pause" {...tapProps(pause)} aria-label="일시정지"><i /><span className="lb">일시정지</span></Btn>}
          <Btn size="sm" icon="close" {...tapProps(() => back())} aria-label="나가기"><span className="lb">나가기</span></Btn>
        </div>
        <StartDash get={() => ({ charge: runRef.current?.start ?? null, left: runRef.current?.countdownLeft ?? 0 })} />
        <div className="hud-bottom small"><span className="kbd">A</span><span className="kbd">D</span>이동 <span className="kbd">Space</span>점프 <span className="kbd">Shift</span>러시 대시 <span className="kbd">Esc</span>일시정지</div>
        {settings.get().keys && !touchShown() && (
          <div className="keyviews">
            <KeyViewer label={ghost ? '나' : undefined} bits={() => runRef.current?.input.bits() ?? 0} />
            {ghost && <KeyViewer label={`고스트 ${ghost.nickname}`} bits={() => { const r = runRef.current; return r?.ghost && r.countdownLeft <= 0 ? r.ghost.bits() : 0; }} />}
          </div>
        )}
        {paused && !result && (
          <div className="modal-bg">
            <div className="px col" style={{ padding: 18, width: 280, gap: 10 }}>
              <h2 style={{ textAlign: 'center' }}>일시정지</h2>
              <Btn variant="primary" block icon="play" onClick={() => { runRef.current!.paused = false; setPaused(false); }}>계속하기</Btn>
              <Btn block icon="refresh" onClick={restart}>처음부터</Btn>
              <Btn block icon="info" onClick={() => go({ name: 'map', id: map.id }, { replace: true })}>맵 정보</Btn>
              <Btn block icon="close" onClick={() => back()}>나가기</Btn>
            </div>
          </div>
        )}
        {result && (
          <div className="modal-bg" style={{ background: 'rgba(5,7,13,0.55)' }}>
            <div className="px col" style={{ padding: 20, width: 340, gap: 12, alignItems: 'center' }}>
              <div className="banner" style={{ position: 'static', transform: 'none', padding: 0 }}><div className="big">완주!</div></div>
              <div className="hud-time" style={{ fontSize: 30 }}>{fmtMs(result.ms)}</div>
              {ghost && <div className={result.ms < ghost.ms ? 'gold' : 'muted'}>{result.ms === ghost.ms ? '고스트와 동시에 들어왔어요!' : `고스트보다 ${(Math.abs(result.ms - ghost.ms) / 1000).toFixed(2)}초 ${result.ms < ghost.ms ? '빨랐어요!' : '늦었어요'}`}</div>}
              {result.pending && <div className="small muted">서버에서 기록 검증 중...</div>}
              {result.server?.personalBest && map.status === 'published' && <div className="gold">새로운 개인 최고 기록!</div>}
              {map.status !== 'published' && <div className="small muted">임시저장 맵은 기록이 저장되지 않아요.</div>}
              <div className="row small muted" style={{ gap: 14 }}>
                <span>점프 {result.stats.jumps}</span><span>사망 {result.stats.deaths}</span><span>체크포인트 {result.stats.checkpoints}</span>
              </div>
              {result.server?.reward && (
                <div className="row" style={{ gap: 10 }}>
                  <span className="chip coin"><Icon name="coin" />+{result.server.reward.coins}</span>
                  <span className="chip">EXP +{result.server.reward.xp}</span>
                </div>
              )}
              <div className="row" style={{ width: '100%' }}>
                <Btn className="grow" variant="primary" icon="refresh" onClick={restart}>다시 달리기</Btn>
                <Btn className="grow" icon="maps" onClick={() => go({ name: 'map', id: map.id }, { replace: true })}>맵 정보</Btn>
              </div>
              <Btn block variant="ghost" onClick={() => back()}>나가기</Btn>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
