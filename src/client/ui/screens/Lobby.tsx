import { useEffect, useState } from 'react';
import { TopBar, Btn, Icon, Diff, Modal, MapThumb } from '../common.tsx';
import { useApp, go, toast } from '../../state/app.ts';
import { net } from '../../net/socket.ts';
import type { MapSummary, MapMode } from '../../../shared/protocol.ts';
import { THEME_NAMES } from '../../../shared/tiles.ts';
import { MAX_ROOM_PLAYERS } from '../../../shared/protocol.ts';

export function MapPicker({ value, onPick, onClose }: { value?: string; onPick: (m: MapSummary) => void; onClose: () => void }) {
  const backend = useApp((s) => s.backend);
  const [tab, setTab] = useState<'recommended' | 'popular' | 'new' | 'mine'>('recommended');
  const [q, setQ] = useState('');
  const [items, setItems] = useState<MapSummary[]>([]);
  useEffect(() => {
    if (!backend) return;
    const p = tab === 'mine'
      ? backend.myMaps().then((r) => r.filter((m) => m.status === 'published' || true))
      : backend.listMaps({ sort: tab, q: q || undefined, limit: 40 }).then((r) => r.items);
    p.then(setItems).catch(() => setItems([]));
  }, [backend, tab, q]);
  return (
    <Modal title="맵 선택" icon="maps" onClose={onClose} width={760}>
      <div className="row" style={{ marginBottom: 10, flexWrap: 'wrap' }}>
        <div className="tabs">
          {([['recommended', '추천'], ['popular', '인기'], ['new', '최신'], ['mine', '내 맵']] as const).map(([id, l]) => (
            <button key={id} className={'tab' + (tab === id ? ' on' : '')} onClick={() => setTab(id)}>{l}</button>
          ))}
        </div>
        <div className="grow" />
        {tab !== 'mine' && <input className="input" placeholder="검색" value={q} onChange={(e) => setQ(e.target.value)} style={{ width: 180 }} />}
      </div>
      <div className="list px sunk" style={{ maxHeight: 420, overflow: 'auto' }}>
        {items.length === 0 && <div className="empty">맵이 없어요.</div>}
        {items.map((m) => (
          <div key={m.id} className={'list-row' + (m.id === value ? ' sel' : '')} style={{ gridTemplateColumns: '128px 1fr auto' }} onClick={() => onPick(m)}>
            <MapThumb map={m} className="thumb" />
            <div className="col" style={{ gap: 2 }}>
              <span>{m.name} {m.official && <span className="badge-official">공식</span>} {m.status === 'draft' && <span className="badge-draft">임시저장</span>}</span>
              <span className="small muted">{m.authorName} · {THEME_NAMES[m.theme]} · 플레이 {m.plays}</span>
            </div>
            <Diff d={m.difficulty} />
          </div>
        ))}
      </div>
    </Modal>
  );
}

function CreateRoomModal({ onClose }: { onClose: () => void }) {
  const me = useApp((s) => s.me);
  const [name, setName] = useState(`${me?.profile.nickname ?? ''}의 방`);
  const [locked, setLocked] = useState(false);
  const [password, setPassword] = useState('');
  const [max, setMax] = useState(MAX_ROOM_PLAYERS);
  const [mode, setMode] = useState<MapMode>('host');
  const [map, setMap] = useState<MapSummary | null>(null);
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const backend = useApp((s) => s.backend);

  useEffect(() => {
    backend?.listMaps({ sort: 'recommended', limit: 1 }).then((r) => r.items[0] && setMap((m) => m ?? r.items[0])).catch(() => undefined);
  }, [backend]);

  const create = async () => {
    if (!map) return;
    setBusy(true);
    const r = await net.call<{ roomId: string }>('room:create', { name, password: locked ? password : '', mapId: map.id, maxPlayers: max, mapMode: mode });
    setBusy(false);
    if (!r.ok) toast(r.error ?? '방을 만들지 못했어요.', 'bad');
  };

  return (
    <>
      <Modal title="방 만들기" icon="plus" onClose={onClose} width={520}
        foot={<><Btn onClick={onClose}>취소</Btn><Btn variant="primary" disabled={busy || !map || (locked && !password)} onClick={create} icon="check">만들기</Btn></>}>
        <div className="col" style={{ gap: 12 }}>
          <div className="field"><label>방 이름</label><input className="input" maxLength={24} value={name} onChange={(e) => setName(e.target.value)} /></div>
          <div className="field">
            <label>공개 설정</label>
            <div className="row">
              <div className="seg">
                <Btn size="sm" on={!locked} onClick={() => setLocked(false)}>공개</Btn>
                <Btn size="sm" on={locked} onClick={() => setLocked(true)} icon="lock">비밀번호</Btn>
              </div>
              {locked && <input className="input grow" maxLength={16} placeholder="비밀번호" value={password} onChange={(e) => setPassword(e.target.value)} />}
            </div>
          </div>
          <div className="field">
            <label>최대 인원</label>
            <div className="seg">{[2, 3, 4, 5, 6, 7, 8].map((n) => <Btn key={n} size="sm" on={max === n} onClick={() => setMax(n)}>{n}명</Btn>)}</div>
          </div>
          <div className="field">
            <label>맵 선택 방식</label>
            <div className="seg">
              <Btn size="sm" on={mode === 'host'} onClick={() => setMode('host')}>방장이 선택</Btn>
              <Btn size="sm" on={mode === 'random'} onClick={() => setMode('random')}>매 판 랜덤</Btn>
            </div>
          </div>
          <div className="field">
            <label>{mode === 'random' ? '첫 판 맵 (이후 랜덤)' : '맵'}</label>
            <button className="px p2 list-row" style={{ gridTemplateColumns: '112px 1fr auto', border: 0, color: 'inherit', textAlign: 'left' }} onClick={() => setPicking(true)}>
              {map ? <MapThumb map={map} className="thumb" /> : <span />}
              <span className="col" style={{ gap: 2 }}><span>{map?.name ?? '선택해 주세요'}</span><span className="small muted">{map?.authorName}</span></span>
              <span className="small cyan">변경</span>
            </button>
          </div>
        </div>
      </Modal>
      {picking && <MapPicker value={map?.id} onClose={() => setPicking(false)} onPick={(m) => { setMap(m); setPicking(false); }} />}
    </>
  );
}

export function Lobby() {
  const rooms = useApp((s) => s.lobby);
  const conn = useApp((s) => s.conn);
  const [creating, setCreating] = useState(false);
  const [pwFor, setPwFor] = useState<string | null>(null);
  const [pw, setPw] = useState('');
  const [filter, setFilter] = useState('');
  const [onlyOpen, setOnlyOpen] = useState(false);

  useEffect(() => {
    if (conn !== 'online') return;
    net.emit('lobby:subscribe');
    return () => net.emit('lobby:unsubscribe');
  }, [conn]);

  const join = async (roomId: string, password?: string) => {
    const r = await net.call<{ roomId: string; needPassword?: boolean }>('room:join', { roomId, password });
    if (!r.ok) {
      if ((r as { needPassword?: boolean }).needPassword && !password) { setPwFor(roomId); return; }
      toast(r.error ?? '입장하지 못했어요.', 'bad');
    } else setPwFor(null);
  };

  const quick = async () => {
    const r = await net.call('room:quick');
    if (!r.ok) toast(r.error ?? '빠른 입장에 실패했어요.', 'bad');
  };

  const list = rooms.filter((r) => (!filter || r.name.includes(filter) || r.mapName.includes(filter) || r.hostName.includes(filter)) && (!onlyOpen || (r.phase === 'waiting' && r.players < r.maxPlayers && !r.locked)));
  const cols = '56px minmax(0, 1.4fr) minmax(0, 1fr) 90px 80px 90px';

  return (
    <div className="screen">
      <TopBar title="공방" icon="users" onBack={() => go({ name: 'menu' })} />
      <div className="content">
        <div className="wrap col" style={{ gap: 12 }}>
          <div className="row" style={{ flexWrap: 'wrap' }}>
            <Btn variant="primary" size="lg" icon="bolt" disabled={conn !== 'online'} onClick={quick}>빠른 입장</Btn>
            <Btn size="lg" icon="plus" disabled={conn !== 'online'} onClick={() => setCreating(true)}>방 만들기</Btn>
            <div className="grow" />
            <input className="input" style={{ width: 200 }} placeholder="방 이름 · 맵 · 방장 검색" value={filter} onChange={(e) => setFilter(e.target.value)} />
            <Btn size="sm" on={onlyOpen} onClick={() => setOnlyOpen(!onlyOpen)}>입장 가능한 방만</Btn>
          </div>
          <div className="px">
            <div className="list-head" style={{ gridTemplateColumns: cols }}>
              <span>번호</span><span>방 이름</span><span>맵</span><span>난이도</span><span>인원</span><span>상태</span>
            </div>
            {conn !== 'online' && <div className="empty">서버에 연결하는 중...</div>}
            {conn === 'online' && list.length === 0 && (
              <div className="empty">
                <Icon name="users" scale={3} />
                <div>열린 방이 없어요. 직접 방을 만들거나 빠른 입장을 눌러 보세요.</div>
              </div>
            )}
            {list.map((r) => {
              const full = r.players >= r.maxPlayers;
              const playing = r.phase !== 'waiting';
              return (
                <div key={r.id} className="list-row" style={{ gridTemplateColumns: cols, opacity: full || playing ? 0.6 : 1 }} onClick={() => !playing && !full && join(r.id)}>
                  <span className="muted" style={{ fontFamily: 'var(--f-mono)' }}>{String(r.id).padStart(3, '0')}</span>
                  <span className="row ell" style={{ gap: 6 }}>{r.locked && <Icon name="lock" scale={1} tint="#ffd65c" />}<span className="ell">{r.name}</span><span className="small dim hide-sm">· {r.hostName}</span></span>
                  <span className="ell">{r.mapName}<span className="small dim"> · {THEME_NAMES[r.mapTheme as 'meadow'] ?? ''}</span></span>
                  <Diff d={r.mapDifficulty} />
                  <span><span className={full ? 'red' : ''}>{r.players}</span>/{r.maxPlayers}</span>
                  <span className={playing ? 'gold' : full ? 'red' : 'green'}>{playing ? '게임 중' : full ? '가득 참' : '대기 중'}</span>
                </div>
              );
            })}
          </div>
          <div className="small dim">방은 최대 8명 · 방장이 맵을 고르고 시작해요 · 1등이 들어오면 10초 뒤 경기 종료</div>
        </div>
      </div>
      {creating && <CreateRoomModal onClose={() => setCreating(false)} />}
      {pwFor && (
        <Modal title="비밀번호 입력" icon="lock" onClose={() => setPwFor(null)} width={360}
          foot={<><Btn onClick={() => setPwFor(null)}>취소</Btn><Btn variant="primary" onClick={() => join(pwFor, pw)}>입장</Btn></>}>
          <form onSubmit={(e) => { e.preventDefault(); void join(pwFor, pw); }}>
            <input className="input" style={{ width: '100%' }} autoFocus type="password" value={pw} onChange={(e) => setPw(e.target.value)} placeholder="비밀번호" />
          </form>
        </Modal>
      )}
    </div>
  );
}
