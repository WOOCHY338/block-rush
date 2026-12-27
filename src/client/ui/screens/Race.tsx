import { useEffect, useRef, useState } from 'react';
import { Btn, Icon, Avatar, Modal, fmtMs, OfficialMark } from '../common.tsx';
import { GameHost, tapProps } from '../game/GameHost.tsx';
import { phoneUI, raceClass } from '../../game/input.ts';
import { StartDash } from '../game/StartDash.tsx';
import { useApp, go, setState, leaveRoom, selfId } from '../../state/app.ts';
import { GameView } from '../../game/view.ts';
import { OnlineRace, type LiveRow } from '../../game/online.ts';
import { audio } from '../../game/audio/audio.ts';
import type { RaceResult } from '../../../shared/protocol.ts';
import { getItem } from '../../../shared/cosmetics.ts';
import { Level } from '../../../shared/map.ts';
import { DRAFT } from '../../../shared/physics.ts';
import { settings } from '../../state/settings.ts';

export function ResultsTable({ result, myId }: { result: RaceResult; myId: string }) {
  return (
    <div className="px sunk" style={{ padding: 0 }}>
      {result.rows.map((r, i) => (
        <div key={r.userId} className={'res-row' + (r.userId === myId ? ' me' : '')} style={{ animationDelay: `${i * 70}ms` }}>
          <span className={'rk r' + (r.finished ? r.rank : 0)}>{r.finished ? r.rank : '-'}</span>
          <Avatar look={r.look} scale={2} anim={r.finished && r.rank === 1 ? 'win' : 'idle'} animate={r.finished && r.rank === 1} />
          <span className="col" style={{ gap: 0 }}>
            <span className={r.userId === myId ? 'gold' : ''}>{r.nickname}<OfficialMark id={r.userId} /></span>
            <span className="small muted">{r.finished ? (r.rank === 1 ? '우승' : `${r.rank}위 완주`) : '미완주 (공동 최하위)'}</span>
          </span>
          <span style={{ fontFamily: 'var(--f-mono)', fontSize: 14 }} className={r.finished ? '' : 'dim'}>{r.finished ? fmtMs(r.ms) : 'DNF'}</span>
          <span className="rw row small" style={{ gap: 6, justifyContent: 'flex-end' }}>
            {r.reward && <><span className="gold row" style={{ gap: 2 }}><Icon name="coin" scale={1} />+{r.reward.coins}</span><span className="cyan">EXP+{r.reward.xp}</span></>}
          </span>
        </div>
      ))}
    </div>
  );
}

export function RaceScreen() {
  const race = useApp((s) => s.race);
  const result = useApp((s) => s.result);
  const me = useApp((s) => s.me);
  const room = useApp((s) => s.room);
  const conn = useApp((s) => s.conn);
  const sessRef = useRef<OnlineRace | null>(null);
  const timeRef = useRef<HTMLSpanElement>(null);
  const [live, setLive] = useState<LiveRow[]>([]);
  const [count, setCount] = useState(0);
  const [remain, setRemain] = useState<number | null>(null);
  const [myRank, setMyRank] = useState<number | null>(null);
  const [stale, setStale] = useState(false);
  const tickAcc = useRef(0);
  // draft (차지 대시) HUD: the gauge bar is written straight to the DOM every frame
  const draftBarRef = useRef<HTMLElement>(null);
  const draftBoxRef = useRef<HTMLDivElement>(null);
  const [draftPop, setDraftPop] = useState(0);
  const [leaving, setLeaving] = useState(false); // touch: "leave the race?"
  const [chase, setChase] = useState(0); // catch-up speed bonus in %

  useEffect(() => {
    if (race) audio.music(race.start.settings.bgm);
  }, [race?.start.raceId]);

  useEffect(() => {
    if (result) {
      audio.music('results');
      const mine = result.rows.find((r) => r.userId === selfId());
      if (mine?.reward?.coins) setTimeout(() => audio.play('coin'), 900);
      if (mine?.reward?.item) setTimeout(() => audio.play('levelup'), 1300);
    }
  }, [result?.raceId, result?.rows.find((r) => r.userId === selfId())?.reward?.coins]);

  if (!race || !me) {
    return (
      <div className={raceClass()} style={{ display: 'grid', placeItems: 'center' }}>
        <Btn onClick={() => go({ name: room ? 'room' : 'lobby' }, { replace: true })}>돌아가기</Btn>
      </div>
    );
  }
  const myId = selfId();
  const finished = result && result.raceId === race.start.raceId ? result : null;

  const toRoom = (pick?: boolean) => {
    setState({ race: null });
    go({ name: 'room' }, { replace: true });
    if (pick) sessionStorage.setItem('br.pickMap', '1');
  };

  const quit = () => { leaveRoom(); setState({ race: null }); go({ name: 'lobby' }, { replace: true }); };
  const host = room?.hostId === myId;

  const humanRank = (n: number) => `${n}등`;
  const connected = new Set((room?.members ?? []).filter((m) => m.connected).map((m) => m.id));

  return (
    <div className={raceClass()}>
      <GameHost
        key={race.start.raceId}
        create={(el) => {
          const view = new GameView(el, new Level(race.start.data), race.start.settings.theme);
          view.showNames = settings.get().names;
          const sess = new OnlineRace(view, race.start, myId, race.resume);
          sessRef.current = sess;
          return { view, input: sess.input, frame: (dt) => sess.frame(dt), destroy: () => sess.destroy() };
        }}
        onFrame={(_s, dt) => {
          const sess = sessRef.current;
          if (!sess) return;
          if (timeRef.current) timeRef.current.textContent = fmtMs(sess.elapsedMs());
          const dh = sess.draftHud();
          if (dh.enabled) {
            const box = draftBoxRef.current, bar = draftBarRef.current;
            const show = dh.boost || dh.gauge > 0;
            if (box) box.style.visibility = show ? 'visible' : 'hidden';
            if (bar) {
              bar.style.width = `${Math.round((dh.boost ? 1 : dh.gauge) * 100)}%`;
              bar.parentElement?.classList.toggle('boost', dh.boost);
            }
            if (dh.firedAt > draftPop && performance.now() - dh.firedAt < 1000) setDraftPop(dh.firedAt);
          }
          tickAcc.current += dt;
          const c = sess.countdown();
          if (c !== count) setCount(c);
          if (tickAcc.current > 0.15) {
            tickAcc.current = 0;
            setLive(sess.live(connected));
            const r = sess.remaining();
            setRemain(r === null ? null : Math.ceil(r));
            const mine = sess.finishes.find((f) => f.userId === myId);
            setMyRank(mine ? mine.rank : null);
            setStale(sess.stale());
            const ch = Math.round(sess.draftHud().catchup * DRAFT.CATCHUP_SPEED * 100);
            if (ch !== chase) setChase(ch);
          }
        }}
      />
      <div className="hud">
        <div className="hud-top">
          <div className="hud-box hud-map">
            <span className="n">{race.start.mapName}</span>
            <span className="small muted">{race.start.players.length}명 레이스{sessRef.current?.spectator ? ' · 관전 중' : ''}</span>
          </div>
          <div className="hud-box">
            <div className="small muted">경과 시간</div>
            <span className="hud-time" ref={timeRef}>00:00.00</span>
          </div>
          {phoneUI() && !finished && (
            <>
              <div className="grow" />
              <Btn size="sm" icon="close" aria-label="나가기" {...tapProps(() => { sessRef.current?.input.clearTouch(); setLeaving(true); })}><span className="lb">나가기</span></Btn>
            </>
          )}
        </div>
        {remain !== null && !finished && (
          <div className={'endtimer' + (remain <= 3 ? ' urgent' : '')}>
            <div className="small">{myRank ? `${humanRank(myRank)}로 도착! 경기 종료까지` : '1등 도착! 남은 시간'}</div>
            <div className="big">{remain}초</div>
          </div>
        )}
        <div className={'hud-rank' + (count > 0 ? ' pre' : '')}>
          {live.map((r, i) => (
            <div key={r.id} className={'r' + (r.self ? ' me' : '') + (r.rank ? ' fin' : '')} style={{ opacity: r.connected ? 1 : 0.5 }}>
              <span className={r.rank === 1 ? 'gold' : ''} style={{ fontFamily: 'var(--f-big)' }}>{r.rank ?? i + 1}</span>
              <span className="col" style={{ gap: 2, minWidth: 0 }}>
                <span className="ell small">{r.nickname}<OfficialMark id={r.id} /></span>
                <span className="bar"><i style={{ width: `${Math.round(r.progress * 100)}%`, background: r.rank ? 'var(--good)' : undefined }} /></span>
              </span>
              <span className="p small" style={{ textAlign: 'right' }}>{r.rank ? '완주' : r.connected ? `${Math.round(r.progress * 100)}%` : '끊김'}</span>
            </div>
          ))}
        </div>
        {race.start.draft && !sessRef.current?.spectator && !finished && (
          <div className="hud-draft">
            {draftPop > 0 && performance.now() - draftPop < 1000 && <div className="pop" key={draftPop}>차지 대시!</div>}
            <div ref={draftBoxRef} className="col" style={{ alignItems: 'center', gap: 3, visibility: 'hidden' }}>
              <span className="lbl">차지 대시</span>
              <span className="gauge"><i ref={draftBarRef} /></span>
            </div>
          </div>
        )}
        {chase > 0 && !myRank && !finished && <div className="hud-chase" title="1등과 멀어질수록 더 빨라지고 차지 대시 게이지도 빨리 차요.">추격 부스트 +{chase}%</div>}
        {count > 0 && count <= 3 && !sessRef.current?.charge && <div className="countdown"><div className="n" key={count}>{count}</div></div>}
        <StartDash get={() => ({ charge: sessRef.current?.charge ?? null, left: sessRef.current?.countdownMs() ?? 0 })} />
        {count === 0 && !remain && live.length > 0 && !sessRef.current?.charge?.charge && (sessRef.current?.elapsedMs() ?? 9999) < 900 && <div className="countdown"><div className="n go">GO!</div></div>}
        {myRank && !finished && (
          <div className="banner px" key={myRank}>
            <div className="big">{myRank === 1 ? '1등!' : humanRank(myRank)}</div>
            <div className="muted">{myRank === 1 ? '우승을 축하해요! 다른 플레이어는 10초 안에 들어와야 해요.' : '완주! 결과를 기다리는 중...'}</div>
          </div>
        )}
        {(stale || conn !== 'online') && !finished && <div className="hud-box hud-conn" style={{ position: 'absolute', bottom: 12, left: '50%', transform: 'translateX(-50%)', color: 'var(--accent2)' }}>방장과의 연결이 불안정해요. 다시 연결하는 중...</div>}
        <div className="hud-bottom small"><span className="kbd">A</span><span className="kbd">D</span>이동 <span className="kbd">Space</span>점프{(race.start.settings.dashes ?? 0) > 0 && <> <span className="kbd">Shift</span>러시 대시</>}</div>
        {leaving && !finished && (
          <Modal title="레이스에서 나갈까요?" icon="door" onClose={() => setLeaving(false)} width={340}
            foot={<><Btn onClick={() => setLeaving(false)}>계속 달리기</Btn><Btn variant="danger" icon="close" onClick={quit}>나가기</Btn></>}>
            <p>{host ? '방장이 나가면 방이 닫혀요. 다른 친구들도 모두 나가게 돼요.' : '지금 나가면 이 레이스로 돌아올 수 없어요.'}</p>
          </Modal>
        )}
        {finished && (
          <div className="modal-bg" style={{ background: 'rgba(5,7,13,0.7)' }}>
            <div className="results col" style={{ gap: 12 }}>
              <div className="row">
                <h2 className="grow" style={{ fontSize: 22 }}><Icon name="trophy" scale={2} /> 경기 결과</h2>
                <span className="muted">{finished.mapName}</span>
              </div>
              <ResultsTable result={finished} myId={myId} />
              {(() => {
                const mine = finished.rows.find((r) => r.userId === myId);
                if (!mine?.reward) return null;
                return (
                  <div className="px row res-reward" style={{ padding: '10px 14px', gap: 14 }}>
                    <span className="grow">{mine.finished ? `${mine.rank}위 보상` : '참가 보상'}</span>
                    <span className="chip coin"><Icon name="coin" />+{mine.reward.coins}</span>
                    <span className="chip">EXP +{mine.reward.xp}</span>
                    {mine.reward.levelUp && <span className="chip gold">레벨 업!</span>}
                    {mine.reward.item && <span className="chip green">{getItem(mine.reward.item)?.name} 획득!</span>}
                  </div>
                );
              })()}
              <div className="row res-foot">
                <Btn variant="primary" size="lg" icon="refresh" className="grow" onClick={() => toRoom()}>다시 플레이</Btn>
                <Btn size="lg" icon="maps" className="grow" onClick={() => toRoom(true)}>{room?.hostId === myId ? '다음 맵 선택' : '대기실로'}</Btn>
                <Btn size="lg" icon="users" className="grow" onClick={quit}>공방으로</Btn>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
