// Profile: character customization (own), level / stats, room preview, published maps.
import { useEffect, useState } from 'react';
import { Btn, Icon, TopBar, Modal, fmtDate, OfficialMark } from '../common.tsx';
import { boot } from '../../boot.ts';
import type { Backend } from '../../net/backend.ts';
import { LookPreview } from '../game/LookPreview.tsx';
import { MapCard } from './MapBrowser.tsx';
import { useApp, go, toast, errText, setMe } from '../../state/app.ts';
import { ITEMS, levelFromXp, type Look, type Slot } from '../../../shared/cosmetics.ts';
import type { PublicProfile } from '../../../shared/profile.ts';
import type { MapSummary } from '../../../shared/protocol.ts';
import { itemIconURL, renderRoom } from '../../game/art/items.ts';
import { audio } from '../../game/audio/audio.ts';

const SLOTS: { slot: Slot; key: keyof Look; name: string }[] = [
  { slot: 'color', key: 'color', name: '몸 색' },
  { slot: 'hat', key: 'hat', name: '모자' },
  { slot: 'face', key: 'face', name: '얼굴' },
  { slot: 'trail', key: 'trail', name: '트레일' },
];

export function Profile({ userId }: { userId?: string }) {
  const me = useApp((s) => s.me);
  const backend = useApp((s) => s.backend);
  const own = !userId || userId === me?.profile.id;
  const [user, setUser] = useState<PublicProfile | null>(null);
  const [maps, setMaps] = useState<MapSummary[] | null>(null);
  const [slot, setSlot] = useState<keyof Look>('color');
  const [busy, setBusy] = useState(false);
  const [roomURL, setRoomURL] = useState<string | null>(null);

  useEffect(() => {
    if (!backend || !me) return;
    const id = userId ?? me.profile.id;
    backend.user(id).then((r) => { setUser(r.user); setMaps(r.maps); }).catch((e) => { toast(errText(e), 'bad'); setMaps([]); });
  }, [backend, userId]);

  // own profile always reflects the live state (look/stats change while here)
  const p: PublicProfile | null = own && me
    ? { id: me.profile.id, nickname: me.profile.nickname, look: me.profile.look, level: me.level.level, stats: me.profile.stats, room: me.profile.room, roomHearts: me.profile.roomHearts, createdAt: me.profile.createdAt }
    : user;

  useEffect(() => {
    if (!p) return;
    try { setRoomURL(renderRoom(p.room, 1).toDataURL()); } catch { setRoomURL(null); }
  }, [p && JSON.stringify(p.room)]);

  if (!me || !backend || !p) return <div className="screen"><TopBar title="프로필" icon="profile" /><div className="content muted">불러오는 중...</div></div>;

  const xp = own ? me.level : levelFromXp(0);
  const equip = async (key: keyof Look, id: string) => {
    if (me.profile.look[key] === id) return;
    setBusy(true);
    try {
      const m = await backend.setLook({ [key]: id });
      setMe(m);
      audio.play('ready', { vol: 0.6 });
    } catch (e) { toast(errText(e), 'bad'); } finally { setBusy(false); }
  };
  const s = p.stats;
  const curSlot = SLOTS.find((x) => x.key === slot)!;
  const ownedForSlot = ITEMS.filter((i) => i.slot === curSlot.slot && (me.profile.owned[i.id] ?? 0) > 0);
  const lockedCount = ITEMS.filter((i) => i.slot === curSlot.slot).length - ownedForSlot.length;

  return (
    <div className="screen">
      <TopBar title={own ? '내 프로필' : `${p.nickname}의 프로필`} icon="profile" />
      <div className="content" style={{ overflow: 'auto' }}>
        <div className="wrap profile">
          <div className="px col" style={{ padding: 14, gap: 12 }}>
            <LookPreview look={p.look} height={170} />
            <div className="row" style={{ alignItems: 'flex-end' }}>
              <div className="col grow" style={{ gap: 2 }}>
                <span className="small muted">Lv.{p.level}</span>
                <h2 style={{ margin: 0 }}>{p.nickname}<OfficialMark id={p.id} label /></h2>
                <span className="small muted">{fmtDate(p.createdAt)} 가입</span>
              </div>
              {own && <Btn size="sm" icon="settings" onClick={() => go({ name: 'settings' })}>닉네임 변경</Btn>}
            </div>
            {own && (
              <div className="col" style={{ gap: 4 }}>
                <div className="row small" style={{ justifyContent: 'space-between' }}><span className="muted">경험치</span><span>{xp.into} / {xp.need}</span></div>
                <div className="prog xp"><i style={{ width: `${Math.round((xp.into / xp.need) * 100)}%` }} /></div>
              </div>
            )}
            <div className="stat-grid">
              <Stat label="레이스" value={s.races} />
              <Stat label="1등" value={s.wins} gold />
              <Stat label="시상대" value={s.podiums} />
              <Stat label="완주" value={s.finishes} />
              <Stat label="혼자 완주" value={s.soloClears} />
              <Stat label="출시한 맵" value={maps?.length ?? s.mapsPublished} />
            </div>
            {own && (
              <div className="row small muted" style={{ gap: 12 }}>
                <span><Icon name="calendar" scale={1} /> 출석 {me.profile.attendance.total}일 (연속 {me.attendance.streak}일)</span>
                <span><Icon name="bolt" scale={1} /> 점프 {s.jumps.toLocaleString()}</span>
              </div>
            )}
            {own && <AccountPanel backend={backend} />}
          </div>

          <div className="col" style={{ gap: 16, minWidth: 0 }}>
            {own && (
              <div className="px col" style={{ padding: 14 }}>
                <div className="row">
                  <h3 className="grow" style={{ margin: 0 }}>꾸미기</h3>
                  <Btn size="sm" variant="gold" icon="shop" onClick={() => { sessionStorage.setItem('br.shopTab', curSlot.slot); go({ name: 'shop' }); }}>상점</Btn>
                </div>
                <div className="tabs">
                  {SLOTS.map((x) => (
                    <button key={x.key} className={'tab' + (slot === x.key ? ' on' : '')} onClick={() => setSlot(x.key)}>{x.name}</button>
                  ))}
                </div>
                <div className="item-grid" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(84px, 1fr))' }}>
                  {ownedForSlot.map((it) => (
                    <button key={it.id} disabled={busy} className={`item px r-${it.rarity}` + (me.profile.look[slot] === it.id ? ' sel' : '')} onClick={() => void equip(slot, it.id)}>
                      <img className="ic" src={itemIconURL(it.id, 2)} alt="" draggable={false} />
                      <span className="small ellipsis" style={{ maxWidth: '100%' }}>{it.name}</span>
                    </button>
                  ))}
                  {lockedCount > 0 && (
                    <button className="item px" onClick={() => { sessionStorage.setItem('br.shopTab', curSlot.slot); go({ name: 'shop' }); }}>
                      <Icon name="lock" scale={3} />
                      <span className="small muted">{lockedCount}개 더 있어요</span>
                    </button>
                  )}
                </div>
              </div>
            )}

            <div className="px row" style={{ padding: 12, alignItems: 'stretch', gap: 14 }}>
              {roomURL && <img src={roomURL} alt="" style={{ width: 224, height: 128, imageRendering: 'pixelated', flexShrink: 0, boxShadow: '0 0 0 2px var(--line)' }} />}
              <div className="col grow" style={{ gap: 6, justifyContent: 'center' }}>
                <h3 style={{ margin: 0 }}>{own ? '마이룸' : `${p.nickname}의 방`}</h3>
                <span className="small muted"><Icon name="heart" tint="#ff6475" scale={1} /> 하트 {p.roomHearts} · 가구 {p.room.items.length}개</span>
                <div className="row" style={{ gap: 6 }}>
                  <Btn size="sm" variant="primary" icon="room" onClick={() => go(own ? { name: 'myroom' } : { name: 'myroom', userId: p.id })}>{own ? '방 꾸미기' : '방 구경하기'}</Btn>
                </div>
              </div>
            </div>

            <div className="col">
              <h3 style={{ margin: 0 }}>{own ? '내가 출시한 맵' : '출시한 맵'}</h3>
              {maps === null ? <div className="muted small">불러오는 중...</div>
                : maps.length === 0 ? (
                  <div className="px sunk row" style={{ padding: 16 }}>
                    <span className="muted grow">아직 출시한 맵이 없어요.</span>
                    {own && <Btn size="sm" icon="editor" onClick={() => go({ name: 'editor', id: null })}>맵 만들기</Btn>}
                  </div>
                ) : (
                  <div className="map-grid">{maps.map((m) => <MapCard key={m.id} m={m} onClick={() => go({ name: 'map', id: m.id })} />)}</div>
                )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function Stat({ label, value, gold }: { label: string; value: number; gold?: boolean }) {
  return (
    <div className="px sunk col" style={{ padding: '8px 10px', gap: 2 }}>
      <span className="small muted">{label}</span>
      <b style={{ fontSize: 18, color: gold ? 'var(--accent2)' : undefined }}>{value.toLocaleString()}</b>
    </div>
  );
}

/** Login type, guest → Google linking and sign-out (own profile only). */
function AccountPanel({ backend }: { backend: Backend }) {
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const a = backend.authInfo();
  if (a.kind === 'offline') {
    return <div className="small dim">오프라인 모드: 진행 상황은 이 브라우저에만 저장돼요. 구글 계정 연결은 온라인 서버(Supabase)가 설정되어 있을 때 쓸 수 있어요.</div>;
  }
  const link = async () => {
    setBusy(true);
    try { await backend.linkGoogle(); } catch (e) { toast(errText(e), 'bad'); setBusy(false); }
  };
  const logout = async () => {
    setBusy(true);
    try { await backend.signOut(); setConfirm(false); toast('로그아웃했어요.'); void boot(); } catch (e) { toast(errText(e), 'bad'); setBusy(false); }
  };
  return (
    <div className="px sunk col" style={{ padding: 10, gap: 8 }}>
      <div className="row small" style={{ gap: 8 }}>
        <span className="muted">로그인</span>
        <span className="grow ell">{a.kind === 'google' ? <>Google · <span className="cyan">{a.email ?? '연결됨'}</span></> : '게스트 (이 브라우저 전용)'}</span>
      </div>
      <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
        {a.kind === 'guest' && <Btn size="sm" variant="primary" icon="globe" disabled={busy} onClick={() => void link()}>Google 계정 연결</Btn>}
        <Btn size="sm" variant="ghost" disabled={busy} onClick={() => setConfirm(true)}>로그아웃</Btn>
      </div>
      {a.kind === 'guest' && <div className="small dim">구글 계정을 연결하면 지금까지의 진행 상황 그대로 다른 기기에서도 로그인할 수 있어요.</div>}
      {confirm && (
        <Modal title="로그아웃" icon="profile" onClose={() => setConfirm(false)} width={380}
          foot={<><Btn onClick={() => setConfirm(false)}>취소</Btn><Btn variant="danger" disabled={busy} onClick={() => void logout()}>로그아웃</Btn></>}>
          {a.kind === 'guest'
            ? <p>게스트 계정은 로그아웃하면 <b>다시 접속할 수 없어요.</b> 코인, 아이템, 출시한 맵을 지키려면 먼저 Google 계정을 연결하세요. 그래도 로그아웃할까요?</p>
            : <p>로그아웃할까요? 같은 구글 계정으로 다시 로그인하면 이어서 할 수 있어요.</p>}
        </Modal>
      )}
    </div>
  );
}
