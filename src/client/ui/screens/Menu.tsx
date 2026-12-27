import { useEffect, useRef } from 'react';
import { Btn, Icon, Logo, Avatar, OfficialMark, useCompact } from '../common.tsx';
import { useApp, go, setState } from '../../state/app.ts';
import { levelFromXp, type Look } from '../../../shared/cosmetics.ts';
import { getTileSprite } from '../../game/art/world.ts';
import { getCharFrame, CHAR_ANIM_FRAMES, CHAR_ANIM_FPS, type CharAnim } from '../../game/art/character.ts';
import { isOfficialAccount } from '../../../shared/official.ts';
import { T } from '../../../shared/tiles.ts';
import { audio } from '../../game/audio/audio.ts';
import { tutorialDone } from './Tutorial.tsx';
import { net } from '../../net/socket.ts';
import type { UiIcon } from '../../game/art/icons.ts';

/** Little diorama: the player's character idling / hopping on a strip of ground. */
function Stage({ look }: { look: Look }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current!;
    const W = 160, H = 64;
    c.width = W; c.height = H;
    const g = c.getContext('2d')!;
    g.imageSmoothingEnabled = false;
    let raf = 0;
    const t0 = performance.now();
    let hopT = -10;
    const onClick = () => { hopT = (performance.now() - t0) / 1000; audio.play('jump'); };
    c.addEventListener('pointerdown', onClick);
    const loop = () => {
      const t = (performance.now() - t0) / 1000;
      g.clearRect(0, 0, W, H);
      for (let x = 0; x < W / 16; x++) {
        const mask = (x > 0 ? 8 : 0) | (x < W / 16 - 1 ? 2 : 0) | 4;
        const spr = getTileSprite('meadow', T.GROUND, mask, x * 37);
        if (spr) { g.drawImage(spr, x * 16, H - 16); }
        if (x % 3 === 1) { const d = getTileSprite('meadow', x % 2 ? T.DECO_GRASS : T.DECO_FLOWER, 0, x); if (d) g.drawImage(d, x * 16, H - 32); }
      }
      const ht = t - hopT;
      let anim: CharAnim = 'idle';
      let y = 0;
      if (ht >= 0 && ht < 0.62) {
        const v = 3.6, gr = 0.2;
        const tk = ht * 60;
        y = Math.max(0, v * tk - 0.5 * gr * tk * tk);
        anim = v - gr * tk > 0 ? 'jump' : 'fall';
      } else if (Math.floor(t / 6) % 2 === 1 && (t % 6) < 1.4) anim = 'win';
      const n = CHAR_ANIM_FRAMES[anim];
      const f = anim === 'jump' || anim === 'fall' ? 0 : Math.floor(t * CHAR_ANIM_FPS[anim]) % n;
      g.drawImage(getCharFrame(look, anim, f), W / 2 - 12, H - 16 - 24 - Math.round(y));
      raf = requestAnimationFrame(loop);
    };
    loop();
    return () => { cancelAnimationFrame(raf); c.removeEventListener('pointerdown', onClick); };
  }, [look.color, look.hat, look.face]);
  return <canvas ref={ref} className="stage-canvas" title="클릭하면 점프!" />;
}

function MenuButton({ icon, title, desc, onClick, main, disabled, tag, badge }: { icon: UiIcon; title: string; desc: string; onClick: () => void; main?: boolean; disabled?: boolean; tag?: string; badge?: boolean }) {
  return (
    <button className={'menu-btn' + (main ? ' main' : '')} disabled={disabled} onClick={() => { audio.play('click'); onClick(); }} onMouseEnter={() => !disabled && audio.play('hover', { vol: 0.5 })}>
      <Icon name={icon} scale={main ? 3 : 2} tint={main ? '#0b1626' : undefined} />
      <span className="col" style={{ gap: 0 }}>
        <span className="t">{title}</span>
        <span className="d">{desc}</span>
      </span>
      <span className="row" style={{ gap: 6 }}>
        {badge && <span className="badge" />}
        {tag && <span className="tag">{tag}</span>}
        <span className="menu-arrow"><Icon name="play" tint={main ? '#0b1626' : undefined} /></span>
      </span>
    </button>
  );
}

export function Menu() {
  const me = useApp((s) => s.me);
  const backend = useApp((s) => s.backend);
  const conn = useApp((s) => s.conn);
  const note = useApp((s) => s.serverNote);
  const compact = useCompact();
  if (!me) return null;
  const lv = levelFromXp(me.profile.xp);
  const online = backend?.mode === 'online';
  const dash = online && (backend.isAdmin() || isOfficialAccount(me.profile.id));
  const rooms = net.available();
  const missionsDone = me.missions.list.filter((m) => m.progress >= m.goal).length;
  const claimable = me.missions.list.some((m) => m.progress >= m.goal && !m.claimed) || (missionsDone === 3 && !me.missions.bonusClaimed && me.missions.list.every((m) => m.claimed));

  return (
    <div className="screen">
      <div className={'topbar menubar' + (dash ? ' has-dash' : '')}>
        <div className="title" style={{ gap: 10 }}>
          <Avatar look={me.profile.look} scale={1} />
          <span className="nm"><span>{me.profile.nickname}</span><OfficialMark id={me.profile.id} label /></span>
          <span className="chip lv">Lv.{lv.level}</span>
          {backend?.isAdmin() && <span className="chip gold hide-sm" title="모든 아이템이 열려 있어요">관리자</span>}
          <span className="prog xp hide-sm" style={{ width: 90 }} title={`경험치 ${lv.into}/${lv.need}`}><i style={{ width: `${(lv.into / lv.need) * 100}%` }} /></span>
        </div>
        <div className="spacer" />
        <span className="chip coin"><Icon name="coin" />{me.profile.coins.toLocaleString()}</span>
        <span className="chip" title={online ? (conn === 'online' ? '서버 연결됨' : '연결 중') : '오프라인 모드'}>
          <span className={'dot ' + (!online ? 'off' : conn === 'online' ? '' : 'wait')} />
          <span className="hide-sm">{!online ? '오프라인' : conn === 'online' ? '온라인' : '연결 중'}</span>
        </span>
        {dash && <Btn variant="ghost" icon="eye" onClick={() => go({ name: 'dashboard' })} aria-label="대시보드"><span className="hide-sm">대시보드</span></Btn>}
        <Btn variant="ghost" icon="settings" onClick={() => go({ name: 'settings' })} aria-label="설정" />
      </div>
      <div className="menu">
        <div className="menu-left">
          <div className="menu-logo"><Logo scale={compact ? 3 : 5} /></div>
          <div className="muted menu-tagline">직접 만든 맵에서, 8명이 함께, 단 한 번의 질주.</div>
          <div className="menu-stage"><Stage look={me.profile.look} /></div>
          <div className="menu-daily">
            <button className="px daily-card" onClick={() => { audio.play('click'); setState({ modal: 'attendance' }); }}>
              <Icon name="calendar" scale={3} />
              <span className="col grow" style={{ gap: 0 }}>
                <span style={{ fontFamily: 'var(--f-big)', fontSize: 14 }}>출석체크</span>
                <span className="small muted">{me.attendance.checkedToday ? `${me.attendance.streak}일 연속 출석 중` : '오늘 보상을 받아가세요'}</span>
              </span>
              {!me.attendance.checkedToday && <span className="badge" style={{ width: 10, height: 10, background: 'var(--bad)', boxShadow: '0 0 0 2px var(--line)' }} />}
            </button>
            <button className="px daily-card" onClick={() => { audio.play('click'); setState({ modal: 'missions' }); }}>
              <Icon name="mission" scale={3} />
              <span className="col grow" style={{ gap: 0 }}>
                <span style={{ fontFamily: 'var(--f-big)', fontSize: 14 }}>오늘의 미션</span>
                <span className="small muted">{missionsDone}/3 완료</span>
              </span>
              {claimable && <span className="badge" style={{ width: 10, height: 10, background: 'var(--bad)', boxShadow: '0 0 0 2px var(--line)' }} />}
            </button>
          </div>
        </div>
        <div className="menu-right">
          <MenuButton main icon="users" title="공방 입장" desc={rooms ? '방을 만들거나 참가해 최대 8명과 레이스' : 'Supabase를 연결하면 이용할 수 있어요'}
            disabled={!rooms} onClick={() => go({ name: 'lobby' })} tag={rooms ? undefined : '오프라인'} />
          <MenuButton icon="maps" title="유저맵" desc="인기 · 최신 · 추천 맵 탐색과 혼자 달리기" onClick={() => go({ name: 'maps' })} />
          <MenuButton icon="editor" title="맵 제작" desc="나만의 코스를 만들고 공유하기" onClick={() => { sessionStorage.setItem('br.mapsTab', 'mine'); go({ name: 'maps' }); }} />
          <MenuButton icon="shop" title="상점" desc="캐릭터 색 · 모자 · 액세서리 · 가구" onClick={() => go({ name: 'shop' })} />
          <MenuButton icon="room" title="마이룸" desc="가구를 배치해 나만의 방 꾸미기" onClick={() => go({ name: 'myroom' })} />
          <MenuButton icon="profile" title="프로필" desc="꾸미기 · 기록 · 내가 만든 맵" onClick={() => go({ name: 'profile' })} />
          {note && (
            <div className="px flat p2 small muted wide" style={{ padding: '8px 10px' }}>
              {note}
            </div>
          )}
          {online && conn !== 'online' && <div className="small gold wide">Supabase와 다시 연결하는 중...</div>}
          <Btn variant={tutorialDone() ? 'ghost' : 'primary'} size="sm" icon="info" onClick={() => go({ name: 'tutorial' })}>{tutorialDone() ? '튜토리얼 · 조작법' : '처음이라면? 1분 튜토리얼'}</Btn>
        </div>
      </div>
    </div>
  );
}
