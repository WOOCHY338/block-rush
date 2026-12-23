import { useEffect, useState, useSyncExternalStore } from 'react';
import { TopBar, Btn, Icon, Diff, Modal, MapThumb } from '../common.tsx';
import { useApp, go, toast, setState } from '../../state/app.ts';
import { net } from '../../net/socket.ts';
import { TURN_KEY, hasTurn } from '../../net/p2p.ts';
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
    const r = await net.createRoom({ name, password: locked ? password : '', mapId: map.id, maxPlayers: max, mapMode: mode });
    setBusy(false);
    if (!r.ok) toast(r.error ?? '방을 만들지 못했어요.', 'bad');
    else onClose();
  };

  return (
    <>
      <Modal title="방 만들기" icon="plus" onClose={onClose} width={520}
        foot={<><Btn onClick={onClose}>취소</Btn><Btn variant="primary" disabled={busy || !map || (locked && !password)} onClick={create} icon="check">{busy ? '여는 중...' : '만들기'}</Btn></>}>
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

/** P2P help + optional TURN servers (stored in localStorage br.turn). */
function P2PHelpModal({ onClose }: { onClose: () => void }) {
  const [turn, setTurn] = useState(() => {
    try { return localStorage.getItem(TURN_KEY) ?? ''; } catch { return ''; }
  });
  const [err, setErr] = useState<string | null>(null);
  const save = () => {
    const t = turn.trim();
    if (!t) { localStorage.removeItem(TURN_KEY); toast('TURN 설정을 지웠어요.', 'good'); onClose(); return; }
    try {
      const v = JSON.parse(t) as unknown;
      if (!Array.isArray(v) || !v.every((x) => x && typeof x === 'object' && 'urls' in x)) throw new Error('shape');
      localStorage.setItem(TURN_KEY, JSON.stringify(v));
      toast('TURN 서버를 저장했어요. 다음 연결부터 사용돼요.', 'good');
      onClose();
    } catch {
      setErr('JSON 배열 형식이 아니에요. 예: [{"urls":"turn:turn.example.com:3478","username":"id","credential":"pw"}]');
    }
  };
  const mode = net.mode();
  return (
    <Modal title="공방 연결 도움말" icon="settings" onClose={onClose} width={560}
      foot={<><Btn onClick={onClose}>닫기</Btn><Btn variant="primary" icon="save" onClick={save}>저장</Btn></>}>
      <div className="col" style={{ gap: 10 }}>
        <div className="small">
          공방은 <b>P2P</b>로 동작해요. 방을 만든 사람(방장)의 컴퓨터가 게임을 진행하고, 다른 플레이어는 방장 컴퓨터에 직접 연결해요.
          서버(Supabase)는 방 목록을 보여 주고 연결을 이어 주는 데만 쓰여요.
        </div>
        <ul className="small muted" style={{ margin: 0, paddingLeft: 18 }}>
          <li>방장이 나가면 대기실은 다음 사람에게 자동으로 넘어가요. 게임 중에 방장이 나가면 그 판은 끝나요.</li>
          <li>방장은 게임 중에 창을 닫거나 새로고침하지 마세요.</li>
          <li>학교·회사 네트워크, 일부 모바일 데이터에서는 P2P가 막힐 수 있어요. 그럴 땐 다른 네트워크를 쓰거나 TURN 서버를 설정하세요.</li>
        </ul>
        <div className="small dim">현재 중계 방식: {mode === 'supabase' ? 'Supabase Realtime' : mode === 'local' ? '같은 브라우저 탭끼리 (로컬 테스트)' : '사용할 수 없음'}{hasTurn() ? ' · TURN 설정됨' : ''}</div>
        <div className="field">
          <label>TURN 서버 (선택, JSON 배열)</label>
          <textarea className="input" rows={4} style={{ width: '100%', fontFamily: 'var(--f-mono)', fontSize: 12 }} value={turn}
            placeholder='[{"urls":"turn:turn.example.com:3478","username":"id","credential":"pw"}]'
            onChange={(e) => { setTurn(e.target.value); setErr(null); }} />
          {err && <div className="small red">{err}</div>}
        </div>
      </div>
    </Modal>
  );
}

function useNetStatus() {
  return useSyncExternalStore((f) => net.subscribe(f), () => net.status);
}

export function Lobby() {
  const rooms = useApp((s) => s.lobby);
  const status = useNetStatus();
  const [creating, setCreating] = useState(false);
  const [help, setHelp] = useState(false);
  const [pwFor, setPwFor] = useState<string | null>(null);
  const [pw, setPw] = useState('');
  const [filter, setFilter] = useState('');
  const [onlyOpen, setOnlyOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const mode = net.mode();
  const usable = mode !== null && !busy;

  useEffect(() => {
    if (!mode) return;
    return net.watchRooms((list) => setState({ lobby: list }));
  }, [mode]);

  const join = async (roomId: string, password?: string) => {
    setBusy('join');
    const r = await net.joinRoom(roomId, password ?? '');
    setBusy(null);
    if (!r.ok) {
      if (r.needPassword && !password) { setPwFor(roomId); setPw(''); return; }
      toast(r.error ?? '입장하지 못했어요.', 'bad');
    } else setPwFor(null);
  };

  const quick = async () => {
    setBusy('quick');
    const r = await net.quickJoin();
    setBusy(null);
    if (!r.ok) toast(r.error ?? '빠른 입장에 실패했어요.', 'bad');
  };

  const list = rooms.filter((r) => (!filter || r.name.includes(filter) || r.mapName.includes(filter) || r.hostName.includes(filter)) && (!onlyOpen || (r.phase === 'waiting' && r.players < r.maxPlayers && !r.locked)));
  const cols = '56px minmax(0, 1.4fr) minmax(0, 1fr) 90px 80px 90px';

  return (
    <div className="screen">
      <TopBar title="공방" icon="users" onBack={() => go({ name: 'menu' })} right={<Btn size="sm" icon="settings" onClick={() => setHelp(true)}>연결 도움말</Btn>} />
      <div className="content">
        <div className="wrap col" style={{ gap: 12 }}>
          {!mode && (
            <div className="px col" style={{ padding: 16, gap: 8 }}>
              <div className="row" style={{ gap: 8 }}><Icon name="lock" tint="#ffd65c" /><b>공방을 사용할 수 없어요</b></div>
              <div className="small muted">
                공방은 방장 컴퓨터에 P2P로 연결하는데, 방 목록과 연결 중계에 Supabase가 필요해요.
                지금은 Supabase가 설정되어 있지 않아서 공방이 꺼져 있어요. 설정 화면에서 Supabase 프로젝트를 연결하면 바로 쓸 수 있어요.
              </div>
              <div className="small dim">혼자 달리기, 맵 제작, 꾸미기는 그대로 즐길 수 있어요. (개발용: 주소 끝에 ?p2p=local 을 붙이면 같은 브라우저의 탭끼리 테스트할 수 있어요.)</div>
              <div className="row"><Btn size="sm" icon="settings" onClick={() => go({ name: 'settings' })}>설정으로</Btn></div>
            </div>
          )}
          {mode && (status.phase === 'connecting' || busy) && (
            <div className="px row" style={{ padding: '10px 14px', gap: 10 }}>
              <span className="dot wait" /><span>P2P 연결 중... {busy === 'quick' ? '(열린 방을 찾고 있어요)' : ''}</span>
            </div>
          )}
          {mode && status.phase === 'failed' && !busy && (
            <div className="px col" style={{ padding: '10px 14px', gap: 4, borderColor: 'var(--accent2)' }}>
              <span className="red">연결 실패: {status.error}</span>
              {status.hint && <span className="small muted">{status.hint}</span>}
              {status.hint && <span className="small"><a href="#" className="cyan" onClick={(e) => { e.preventDefault(); setHelp(true); }}>TURN 서버 설정하기</a></span>}
            </div>
          )}
          <div className="row" style={{ flexWrap: 'wrap' }}>
            <Btn variant="primary" size="lg" icon="bolt" disabled={!usable} onClick={quick}>빠른 입장</Btn>
            <Btn size="lg" icon="plus" disabled={!usable} onClick={() => setCreating(true)}>방 만들기</Btn>
            <div className="grow" />
            <input className="input" style={{ width: 200 }} placeholder="방 이름 · 맵 · 방장 검색" value={filter} onChange={(e) => setFilter(e.target.value)} />
            <Btn size="sm" on={onlyOpen} onClick={() => setOnlyOpen(!onlyOpen)}>입장 가능한 방만</Btn>
          </div>
          <div className="px">
            <div className="list-head" style={{ gridTemplateColumns: cols }}>
              <span>번호</span><span>방 이름</span><span>맵</span><span>난이도</span><span>인원</span><span>상태</span>
            </div>
            {!mode && <div className="empty">공방이 꺼져 있어요.</div>}
            {mode && list.length === 0 && (
              <div className="empty">
                <Icon name="users" scale={3} />
                <div>열린 방이 없어요. 직접 방을 만들거나 빠른 입장을 눌러 보세요.</div>
              </div>
            )}
            {mode && list.map((r) => {
              const full = r.players >= r.maxPlayers;
              const playing = r.phase !== 'waiting';
              return (
                <div key={r.id} className="list-row" style={{ gridTemplateColumns: cols, opacity: full || playing ? 0.6 : 1 }} onClick={() => !playing && !full && usable && join(r.id)}>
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
          <div className="small dim">방은 최대 8명 · 방장 컴퓨터가 게임을 진행해요(P2P) · 1등이 들어오면 10초 뒤 경기 종료</div>
        </div>
      </div>
      {creating && <CreateRoomModal onClose={() => setCreating(false)} />}
      {help && <P2PHelpModal onClose={() => setHelp(false)} />}
      {pwFor && (
        <Modal title="비밀번호 입력" icon="lock" onClose={() => setPwFor(null)} width={360}
          foot={<><Btn onClick={() => setPwFor(null)}>취소</Btn><Btn variant="primary" disabled={!!busy} onClick={() => join(pwFor, pw)}>입장</Btn></>}>
          <form onSubmit={(e) => { e.preventDefault(); void join(pwFor, pw); }}>
            <input className="input" style={{ width: '100%' }} autoFocus type="password" value={pw} onChange={(e) => setPw(e.target.value)} placeholder="비밀번호" />
          </form>
        </Modal>
      )}
    </div>
  );
}
