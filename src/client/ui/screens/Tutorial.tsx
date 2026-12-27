// Playable tutorial: a short course with one instruction at a time. Opens by itself for new accounts.
import { useEffect, useRef, useState } from 'react';
import { Btn } from '../common.tsx';
import { GameHost } from '../game/GameHost.tsx';
import { useApp, go } from '../../state/app.ts';
import { settings } from '../../state/settings.ts';
import { Level } from '../../../shared/map.ts';
import { TILE } from '../../../shared/tiles.ts';
import { draftContext, EV_DIE, EV_DRAFT } from '../../../shared/physics.ts';
import { tutorialMap, tutorialStepAt, coachStep, TUTORIAL_STEPS, TUTORIAL_DASHES, COACH, COACH_Y, type TutorialKey } from '../../../shared/tutorial.ts';
import { defaultLook } from '../../../shared/cosmetics.ts';
import { GameView, type Actor } from '../../game/view.ts';
import { LocalRun } from '../../game/local.ts';
import { isTouchDevice } from '../../game/input.ts';
import { audio } from '../../game/audio/audio.ts';
import { net } from '../../net/socket.ts';

const DONE_KEY = 'br.tutorial';
export function tutorialDone(): boolean {
  try { return localStorage.getItem(DONE_KEY) === '1'; } catch { return true; }
}
function markDone() {
  try { localStorage.setItem(DONE_KEY, '1'); } catch { /* private mode */ }
}

const KEYS: Record<TutorialKey, { caps: string[]; touch: string; label: string }> = {
  move: { caps: ['D', '→'], touch: '왼쪽 아래 화살표', label: '달리기' },
  jump: { caps: ['Space'], touch: '큰 번개 버튼', label: '점프' },
  dash: { caps: ['Shift'], touch: '작은 대시 버튼', label: '대시' },
};

export function TutorialScreen() {
  const me = useApp((s) => s.me);
  const runRef = useRef<LocalRun | null>(null);
  const coachRef = useRef<{ x: number; actor: Actor | null }>({ x: 0, actor: null });
  const deaths = useRef(0);
  const [step, setStep] = useState(0);
  const [hint, setHint] = useState(false);
  const [boosts, setBoosts] = useState(0);
  const [done, setDone] = useState(false);
  const [touch] = useState(() => settings.get().touch === 'on' || (settings.get().touch === 'auto' && isTouchDevice()));

  useEffect(() => {
    audio.music('breeze');
    return () => { audio.music('menu'); };
  }, []);

  const placeCoach = (view: GameView) => {
    const a = view.addActor('coach', { ...defaultLook(2), hat: 'h_cap' }, '코치', false);
    a.y = COACH_Y;
    coachRef.current = { x: COACH.from * TILE, actor: a };
    a.x = coachRef.current.x;
  };

  const restart = () => {
    const r = runRef.current;
    if (!r) return;
    r.reset();
    placeCoach(r.view);
    deaths.current = 0;
    setStep(0); setHint(false); setBoosts(0); setDone(false);
  };

  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.code === 'KeyR' && !e.repeat) restart(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, []);

  if (!me) return <div className="race" />;
  const leave = () => { markDone(); go({ name: 'menu' }); };
  const st = TUTORIAL_STEPS[step];

  return (
    <div className="race">
      <GameHost
        create={(el) => {
          const level = new Level(tutorialMap());
          const view = new GameView(el, level, 'meadow');
          const run = new LocalRun(view, level, {
            airJumps: 0, dashes: TUTORIAL_DASHES, look: me.profile.look, name: me.profile.nickname, countdown: false,
            draft: (s) => {
              const c = coachRef.current;
              const x = coachStep(c.x, s.x);
              if (c.actor) { c.actor.vx = x - c.x; c.actor.x = x; }
              c.x = x;
              return draftContext(level, { x: s.x, y: s.y, dead: s.dead > 0, finished: s.finished }, [{ x, y: COACH_Y, dead: false, finished: false }]);
            },
            onEvents: (ev) => {
              if (ev & EV_DRAFT) setBoosts((n) => n + 1);
              if (ev & EV_DIE && ++deaths.current >= 2) setHint(true);
            },
            onFinish: () => { markDone(); setDone(true); },
          });
          runRef.current = run;
          placeCoach(view);
          return { view, input: run.input, frame: (dt) => run.frame(dt), destroy: () => run.destroy() };
        }}
        onFrame={() => {
          const r = runRef.current;
          if (!r) return;
          const i = tutorialStepAt(r.state.x);
          setStep((cur) => {
            if (i <= cur) return cur; // walking back never rewinds the lesson
            deaths.current = 0;
            setHint(false);
            return i;
          });
        }}
      />
      <div className="hud">
        <div className="hud-top">
          <div className="grow" />
          <Btn size="sm" icon="refresh" onClick={restart}>{touch ? '처음부터' : '처음부터 (R)'}</Btn>
          {!done && <Btn size="sm" icon="close" onClick={leave}>건너뛰기</Btn>}
        </div>
        {!done && (
          <div className="tut" key={step} role="status">
            <div className="tut-dots" aria-label={`${step + 1} / ${TUTORIAL_STEPS.length}`}>
              {TUTORIAL_STEPS.map((s, i) => <i key={s.id} className={i < step ? 'ok' : i === step ? 'on' : ''} />)}
            </div>
            <div className="tut-title">{st.title}</div>
            <div className={'tut-text' + (hint ? ' gold' : '')}>{hint ? st.tip : st.text}</div>
            <div className="tut-keys">
              {st.keys.map((k, i) => (
                <span key={k}>
                  {i > 0 && <span className="muted">다음 </span>}
                  {touch ? <b className="cyan">{KEYS[k].touch}</b> : KEYS[k].caps.map((c) => <span className="kbd big" key={c}>{c}</span>)}
                  <span className="muted"> {KEYS[k].label}</span>
                </span>
              ))}
            </div>
          </div>
        )}
        {boosts > 0 && !done && <div className="hud-draft"><div className="pop" key={boosts}>차지 대시!</div></div>}
        {done && (
          <div className="modal-bg" style={{ background: 'rgba(5,7,13,0.55)' }}>
            <div className="px col" style={{ padding: 20, width: 'min(380px, 94vw)', gap: 12 }}>
              <div className="banner" style={{ position: 'static', transform: 'none', padding: 0 }}><div className="big">준비 완료!</div></div>
              <div className="col small" style={{ gap: 4 }}>
                <span>· 1등이 들어오면 <span className="gold">10초 뒤</span>에 경기가 끝나요.</span>
                <span>· 뒤처져도 괜찮아요. 1등과 멀어질수록 점점 더 빨라져요.</span>
                <span>· 러시 대시는 쓸 수 있는 맵이 따로 있어요. (러시 입문 등)</span>
              </div>
              {net.available() && <Btn variant="primary" size="lg" block icon="users" onClick={() => go({ name: 'lobby' })}>친구들과 달리기</Btn>}
              <Btn variant={net.available() ? undefined : 'primary'} block icon="play" onClick={() => go({ name: 'solo', id: 'off-first-dash' })}>혼자 첫 맵 달리기</Btn>
              <div className="row">
                <Btn className="grow" variant="ghost" icon="refresh" onClick={restart}>다시 하기</Btn>
                <Btn className="grow" variant="ghost" onClick={leave}>메뉴로</Btn>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
