// Owner's dashboard: who came today, who is here now and what they are doing.
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { TopBar, Btn, Avatar, OfficialMark, useInterval } from '../common.tsx';
import { useApp, go, errText } from '../../state/app.ts';
import { deviceText } from '../../state/device.ts';
import type { Dashboard } from '../../net/backend.ts';
import { OFFICIAL_MAPS } from '../../../shared/officialMaps.ts';

const SCREEN: Record<string, string> = {
  menu: '메뉴', lobby: '공방 목록', room: '방에서 대기', race: '레이스 중', maps: '맵 구경', map: '맵 정보', editor: '맵 제작', solo: '혼자 달리는 중',
  replay: '리플레이 시청', profile: '프로필', tutorial: '튜토리얼', shop: '상점', myroom: '마이룸', settings: '설정', dashboard: '대시보드', welcome: '첫 화면', boot: '접속 중',
};
const KIND: Record<string, string> = {
  solo: '혼자 달리기 시작', ghost: '고스트와 대결 시작', clear: '완주!', race: '레이스 시작', room: '방에 들어감', edit: '맵 제작 시작', replay: '리플레이 시청', tutorial: '튜토리얼 시작',
};
const mapName = (ref: string | null, name: string | null) => OFFICIAL_MAPS.find((m) => m.id === ref)?.settings.name ?? name ?? (ref ? '비공개 맵' : '');
const hm = (t: string) => new Date(t).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Seoul' });
const mins = (s: number) => (s < 60 ? '1분 미만' : s < 3600 ? `${Math.floor(s / 60)}분` : `${Math.floor(s / 3600)}시간 ${Math.floor((s % 3600) / 60)}분`);
const md = (d: string) => { const [, m, x] = d.split('-'); return `${+m}/${+x}`; };

function Tile({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return <div className="px dash-tile"><span className="small muted">{label}</span><b>{value}</b><span className="small dim">{sub ?? '\u00a0'}</span></div>;
}

/** Visitors per day; days before recording began are left empty instead of claiming zero. */
function Days({ d }: { d: Dashboard }) {
  const [hot, setHot] = useState<number | null>(null);
  const top = Math.max(1, ...d.days.map((x) => x.visitors));
  const known = (day: string) => !!d.since && day >= d.since;
  const text = (x: Dashboard['days'][number]) => `${md(x.day)} · ${known(x.day) ? `방문 ${x.visitors}명` : '방문 기록 없음'} · 가입 ${x.fresh}명`;
  return (
    <div className="px dash-box">
      <div className="row dash-head"><h2 className="grow">최근 14일 방문자</h2><span className="small muted">{text(d.days[hot ?? d.days.length - 1])}</span></div>
      <div className="dash-days" onMouseLeave={() => setHot(null)}>
        {d.days.map((x, i) => (
          <button key={x.day} aria-label={text(x)} className={hot === i ? 'hot' : ''} onMouseEnter={() => setHot(i)} onFocus={() => setHot(i)} onBlur={() => setHot(null)} onClick={() => setHot(i)}>
            <span className="v">{i === d.days.length - 1 || x.visitors === top ? x.visitors : ''}</span>
            <i className={known(x.day) ? '' : 'none'} style={{ height: known(x.day) ? `${Math.max(2, (x.visitors / top) * 100)}px` : undefined }} />
            <span className="t">{i % 2 ? md(x.day) : ''}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

/** Today's players per kind of device (nothing while the server does not send it). */
function Devices({ d, visitors }: { d: Dashboard['devices']; visitors: number }) {
  if (!d) return null;
  const both = d.phone + d.tablet + d.pc > d.known;
  return (
    <div className="px dash-box dash-dev">
      <h2>오늘 접속 기기</h2>
      {d.known === 0 ? <span className="muted small">아직 기록이 없어요.</span> : (
        <>
          <span>휴대폰 <b>{d.phone}명</b></span>
          <span>태블릿 <b>{d.tablet}명</b></span>
          <span>PC <b>{d.pc}명</b></span>
          {(d.known < visitors || both) && <span className="small dim note">{[d.known < visitors && `방문자 ${visitors}명 중 ${d.known}명 확인`, both && '여러 기기는 각각 세요'].filter(Boolean).join(' · ')}</span>}
        </>
      )}
    </div>
  );
}

const SHORT = 10; // rows a phone shows before "더 보기" (styles.css), so the page has no scroll box inside it
function List({ n, children }: { n: number; children: ReactNode }) {
  const [all, setAll] = useState(false);
  return (
    <>
      <div className={'dash-list' + (all ? '' : ' short')}>{children}</div>
      {n > SHORT && <Btn className="dash-more" onClick={() => setAll(!all)}>{all ? '접기' : `${n - SHORT}개 더 보기`}</Btn>}
    </>
  );
}

/** Latest device first, then the others used today. */
const devicesOf = (u: Dashboard['users'][number]) => [...new Set([u.device, ...(u.devices ?? [])])].map(deviceText).filter(Boolean).join(', ');

export function DashboardScreen() {
  const backend = useApp((s) => s.backend);
  const [d, setD] = useState<Dashboard | null>(null);
  const [err, setErr] = useState('');
  const load = useCallback(async () => {
    if (!backend || document.visibilityState !== 'visible') return;
    try { setD(await backend.dashboard()); setErr(''); } catch (e) { setErr(errText(e)); }
  }, [backend]);
  useEffect(() => { void load(); }, [load]);
  useInterval(() => void load(), 30_000);

  const today = d?.days[d.days.length - 1], prev = d?.days[d.days.length - 2];
  const k = d?.kinds ?? {};
  return (
    <div className="screen">
      <TopBar title="대시보드" icon="eye" right={<Btn variant="ghost" icon="refresh" className="dash-refresh" onClick={() => void load()} aria-label="새로고침"><span className="hide-sm">새로고침</span></Btn>} />
      <div className="content">
        <div className="wrap col">
          {err && <div className="px dash-box red">{err}</div>}
          {!d && !err && <div className="muted">불러오는 중...</div>}
          {d && today && (
            <>
              <div className="dash-tiles">
                <Tile label="지금 접속 중" value={`${d.online}명`} sub={`${hm(d.now)} 기준`} />
                <Tile label="오늘 방문자" value={`${today.visitors}명`} sub={prev && d.since && prev.day >= d.since ? `어제 ${prev.visitors}명` : '오늘부터 기록 중'} />
                <Tile label="오늘 새로 가입" value={`${today.fresh}명`} sub={`전체 ${d.total.toLocaleString()}명`} />
                <Tile label="평균 체류 시간" value={mins(d.avg_secs)} sub="오늘, 한 명당" />
                <Tile label="오늘 플레이" value={`${((k.solo ?? 0) + (k.ghost ?? 0) + (k.race ?? 0)).toLocaleString()}번`} sub={`혼자 ${(k.solo ?? 0) + (k.ghost ?? 0)} · 레이스 ${k.race ?? 0}`} />
              </div>
              <Devices d={d.devices} visitors={today.visitors} />
              <Days d={d} />
              <div className="dash-cols">
                <div className="px dash-box">
                  <h2>오늘 온 유저{d.users.length < today.visitors && <span className="small muted"> 최근 {d.users.length}명만 표시</span>}</h2>
                  {!d.users.length && <div className="muted small">아직 아무도 안 왔어요.</div>}
                  <List n={d.users.length}>
                    {d.users.map((u) => (
                      <button key={u.id} className="dash-user" onClick={() => go({ name: 'profile', userId: u.id })}>
                        <Avatar look={u.look} scale={1} />
                        <span className="col grow" style={{ gap: 0 }}>
                          <span className="ell">{u.nickname}<OfficialMark id={u.id} /> <span className="small dim">Lv.{u.level}</span>{u.fresh && <span className="small green"> 신규</span>}</span>
                          <span className="small muted dash-now"><span className="ell">{u.online ? <><span className="dot" /> {SCREEN[u.screen] ?? u.screen}{u.ref ? ` · ${mapName(u.ref, u.map_name)}` : ''}</> : `${hm(u.last_at)}에 나감`}</span>{devicesOf(u) && <span className="dash-device">{devicesOf(u)}</span>}</span>
                          {u.played.length > 0 && <span className="small cyan">{u.played.map((m) => mapName(m.ref, m.map_name) + (m.n > 1 ? ` ×${m.n}` : '')).join(', ')}</span>}
                        </span>
                        <span className="small muted dash-num"><span>{hm(u.first_at)} 접속 · {mins(u.secs)}</span><span>혼자 {u.solo} · 레이스 {u.race} · 완주 {u.clears}</span></span>
                      </button>
                    ))}
                  </List>
                </div>
                <div className="col">
                  <div className="px dash-box">
                    <h2>오늘 인기 맵</h2>
                    {!d.maps.length && <div className="muted small">아직 플레이 기록이 없어요.</div>}
                    {d.maps.map((m, i) => <div key={m.ref} className="row small"><span className="dim">{i + 1}</span><span className="grow ell">{mapName(m.ref, m.map_name)}</span><span className="muted">{m.n}번</span></div>)}
                  </div>
                  <div className="px dash-box">
                    <h2>방금 한 일</h2>
                    {!d.feed.length && <div className="muted small">아직 활동 기록이 없어요.</div>}
                    <List n={d.feed.length}>
                      {d.feed.map((f) => <div key={f.id} className="row small"><span className="dim">{new Date(f.at).toDateString() === new Date(d.now).toDateString() ? hm(f.at) : new Date(f.at).toLocaleDateString('ko-KR', { month: 'numeric', day: 'numeric', timeZone: 'Asia/Seoul' })}</span><span className="grow ell">{f.nickname} <span className={f.kind === 'clear' ? 'green' : 'muted'}>{KIND[f.kind] ?? f.kind}{f.ref ? ` · ${mapName(f.ref, f.map_name)}` : ''}</span></span></div>)}
                    </List>
                  </div>
                </div>
              </div>
              <div className="small dim">닉네임을 만든 유저만 세요. 활동은 1분 안팎으로 늦게 보이고 14일 뒤 지워져요.</div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
