import { useEffect, useRef, useState } from 'react';
import { TopBar, Btn, Icon, Diff, Avatar, MapThumb, Modal, OfficialMark, useCompact } from '../common.tsx';
import { useApp, go, toast, leaveRoom, selfId } from '../../state/app.ts';
import { net } from '../../net/socket.ts';
import { MapPicker } from './Lobby.tsx';
import { ResultsTable } from './Race.tsx';
import { THEME_NAMES, DIFFICULTY_NAMES } from '../../../shared/tiles.ts';
import { isTouchDevice } from '../../game/input.ts';
import { audio } from '../../game/audio/audio.ts';
import type { MapMode } from '../../../shared/protocol.ts';

function SettingsModal({ onClose }: { onClose: () => void }) {
  const room = useApp((s) => s.room)!;
  const [name, setName] = useState(room.name);
  const [pw, setPw] = useState('');
  const [locked, setLocked] = useState(room.locked);
  const [max, setMax] = useState(room.maxPlayers);
  const [mode, setMode] = useState<MapMode>(room.mapMode);
  const save = async () => {
    const r = await net.call('room:settings', { name, password: locked ? (pw || undefined) : '', maxPlayers: max, mapMode: mode });
    if (!r.ok) toast(r.error ?? '변경하지 못했어요.', 'bad');
    else onClose();
  };
  return (
    <Modal title="방 설정" icon="settings" onClose={onClose} width={480} foot={<><Btn onClick={onClose}>취소</Btn><Btn variant="primary" onClick={save} disabled={locked && !room.locked && !pw}>저장</Btn></>}>
      <div className="col" style={{ gap: 12 }}>
        <div className="field"><label>방 이름</label><input className="input" maxLength={24} value={name} onChange={(e) => setName(e.target.value)} /></div>
        <div className="field">
          <label>공개 설정</label>
          <div className="row">
            <div className="seg"><Btn size="sm" on={!locked} onClick={() => setLocked(false)}>공개</Btn><Btn size="sm" on={locked} onClick={() => setLocked(true)} icon="lock">비밀번호</Btn></div>
            {locked && <input className="input grow" maxLength={16} placeholder={room.locked ? '바꿀 때만 입력' : '비밀번호'} value={pw} onChange={(e) => setPw(e.target.value)} />}
          </div>
        </div>
        <div className="field"><label>최대 인원</label><div className="seg seven">{[2, 3, 4, 5, 6, 7, 8].map((n) => <Btn key={n} size="sm" on={max === n} disabled={n < room.members.length} onClick={() => setMax(n)}>{n}명</Btn>)}</div></div>
        <div className="field"><label>맵 선택 방식</label><div className="seg"><Btn size="sm" on={mode === 'host'} onClick={() => setMode('host')}>방장이 선택</Btn><Btn size="sm" on={mode === 'random'} onClick={() => setMode('random')}>매 판 랜덤</Btn></div></div>
      </div>
    </Modal>
  );
}

export function RoomScreen() {
  const room = useApp((s) => s.room);
  const chat = useApp((s) => s.chat);
  const me = useApp((s) => s.me);
  const conn = useApp((s) => s.conn);
  const [text, setText] = useState('');
  const [picking, setPicking] = useState(false);
  const [editing, setEditing] = useState(false);
  const [showResult, setShowResult] = useState(false);
  const [member, setMember] = useState<string | null>(null); // touch: the player whose actions are open
  const compact = useCompact();
  const touch = isTouchDevice();
  const logRef = useRef<HTMLDivElement>(null);
  const prevCount = useRef(0);

  useEffect(() => { audio.music('menu'); }, []);
  useEffect(() => {
    if (sessionStorage.getItem('br.pickMap') && room && me && room.hostId === selfId()) setPicking(true);
    sessionStorage.removeItem('br.pickMap');
  }, []);
  useEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [chat.length]);
  useEffect(() => {
    if (!room) return;
    const n = room.members.length;
    if (prevCount.current && n > prevCount.current) audio.play('join');
    else if (prevCount.current && n < prevCount.current) audio.play('leave');
    prevCount.current = n;
  }, [room?.members.length]);

  useEffect(() => {
    if (!room && !net.roomId && conn !== 'connecting') go({ name: 'lobby' }, { replace: true });
  }, [room, conn]);
  if (!room || !me) return <div className="screen"><TopBar title="대기실" /><div className="empty">방 정보를 불러오는 중...</div></div>;

  const myId = selfId();
  const isHost = room.hostId === myId;
  const mine = room.members.find((m) => m.id === myId);
  const others = room.members.filter((m) => !m.host && m.connected);
  const allReady = others.every((m) => m.ready);
  const send = () => {
    const t = text.trim();
    if (!t) return;
    net.emit('room:chat', t);
    setText('');
  };
  const call = async (ev: string, ...args: unknown[]) => {
    const r = await net.call(ev, ...args);
    if (!r.ok) toast(r.error ?? '실패했어요.', 'bad');
    return r.ok;
  };

  const target = isHost ? room.members.find((m) => m.id === member && m.id !== myId) : undefined;
  const slots = Array.from({ length: 8 }, (_, i) => room.members[i] ?? null);

  return (
    <div className="screen">
      <TopBar title={<span className="row ttl-room" style={{ gap: 8 }}><span className="muted" style={{ fontFamily: 'var(--f-mono)' }}>{String(room.id).padStart(3, '0')}</span>{room.locked && <Icon name="lock" tint="#ffd65c" />}<span>{room.name}</span></span>} icon="door"
        onBack={() => { leaveRoom(); go({ name: 'lobby' }, { replace: true }); }}
        right={isHost ? <Btn size="sm" icon="settings" onClick={() => setEditing(true)} aria-label="방 설정"><span className="hide-sm">방 설정</span></Btn> : undefined} />
      <div className="room">
        <div className="px row room-map">
          <div className="room-thumb"><MapThumb map={room.map} className="thumb" /></div>
          <div className="col grow" style={{ gap: 4, justifyContent: 'center' }}>
            <div className="small muted">{room.mapMode === 'random' ? '랜덤 맵 (시작할 때 결정)' : '선택된 맵'}</div>
            <div className="room-mapname">{room.mapMode === 'random' ? '? ? ?' : room.map.name}</div>
            {room.mapMode !== 'random' && <div className="row small muted" style={{ gap: 10, flexWrap: 'wrap' }}>
              <span>{room.map.authorName}</span>
              <span className="row" style={{ gap: 4 }}><Diff d={room.map.difficulty} />{DIFFICULTY_NAMES[room.map.difficulty]}</span>
              <span>{THEME_NAMES[room.map.theme]}</span>
              {room.map.airJumps > 0 && <span className="gold">공중 점프</span>}
            </div>}
          </div>
          <div className="col" style={{ justifyContent: 'center', gap: 6 }}>
            {isHost && <Btn icon="maps" onClick={() => setPicking(true)}>맵 변경</Btn>}
            {room.lastResult && <Btn size="sm" icon="trophy" onClick={() => setShowResult(true)}>지난 결과</Btn>}
          </div>
        </div>
        <div className="chat px">
          <div className="modal-head" style={{ fontSize: 13 }}><Icon name="chat" />채팅</div>
          <div className="chat-log" ref={logRef}>
            {chat.map((m, i) => (
              <div key={m.id + ':' + i} className={m.from ? (m.fromId === myId ? 'me' : '') : 'sys'}>
                {m.from ? <><span className="who">{m.from}<OfficialMark id={m.fromId} /></span> <span style={{ userSelect: 'text' }}>{m.text}</span></> : <>· {m.text}</>}
              </div>
            ))}
          </div>
          <form className="chat-form" onSubmit={(e) => { e.preventDefault(); send(); }}>
            <input className="input grow" maxLength={120} value={text} onChange={(e) => setText(e.target.value)} placeholder={touch ? '메시지 입력' : '메시지 입력 (Enter)'} enterKeyHint="send" />
            <Btn icon="chat" type="submit" aria-label="보내기" sfx={null} />
          </form>
        </div>
        <div className="col room-main">
          <div className="slots">
            {slots.map((m, i) => {
              if (i >= room.maxPlayers) return <div key={i} className="px slot empty"><Icon name="lock" tint="#66748e" /></div>;
              if (!m) return <div key={i} className="px slot empty">빈 자리</div>;
              return (
                <div key={m.id} className={'px slot' + (m.ready ? ' ready' : '')} onClick={() => { if (touch && isHost && m.id !== myId) { audio.play('click'); setMember(m.id); } }}>
                  {m.host && <span className="crown"><Icon name="crown" /></span>}
                  <span className="lv">Lv.{m.level}</span>
                  <Avatar look={m.look} scale={compact ? 2 : 3} animate={m.ready} anim={m.ready ? 'win' : 'idle'} />
                  <span className={'nick ell' + (m.id === myId ? ' gold' : '')}>{m.nickname}<OfficialMark id={m.id} /></span>
                  {!m.connected ? <span className="state dc">연결 끊김</span> : m.host ? <span className="state h">방장</span> : m.ready ? <span className="state r">준비 완료</span> : <span className="state w">대기 중</span>}
                  {isHost && touch && m.id !== myId && <span className="more"><Icon name="settings" scale={1} /></span>}
                  {isHost && !touch && m.id !== myId && (
                    <span className="actions">
                      <Btn size="sm" icon="crown" title="방장 위임" onClick={() => call('room:host', m.id)} />
                      <Btn size="sm" variant="danger" icon="kick" title="강퇴" onClick={() => call('room:kick', m.id)} />
                    </span>
                  )}
                </div>
              );
            })}
          </div>
          <div className="row room-bar">
            <Btn icon="back" className="room-leave" onClick={() => { leaveRoom(); go({ name: 'lobby' }, { replace: true }); }}>나가기</Btn>
            <div className="grow small muted">
              {conn === 'reconnecting' || conn === 'connecting'
                ? <span className="gold">방장 컴퓨터에 다시 연결하는 중...</span>
                : <>{room.members.length}/{room.maxPlayers}명 · {isHost ? (allReady ? '모두 준비됐어요. 시작하세요!' : '모든 플레이어가 준비하면 시작할 수 있어요.') : '준비 버튼을 누르고 방장을 기다려요.'}</>}
              {isHost && <div className="small dim">{touch ? '게임 중에 다른 앱으로 나가면 판이 끊겨요.' : '내 컴퓨터가 이 방을 진행 중이에요(P2P). 게임 중에는 창을 닫지 마세요.'}</div>}
              {!isHost && net.status.hint && conn === 'online' && <div className="small dim">{net.status.hint}</div>}
            </div>
            {isHost
              ? <Btn variant="primary" size="lg" icon="flag" disabled={!allReady || !net.isHost} onClick={() => call('room:start')} sfx="go">게임 시작</Btn>
              : <Btn variant={mine?.ready ? 'good' : 'gold'} size="lg" icon="ready" onClick={() => call('room:ready', !mine?.ready)} sfx="ready">{mine?.ready ? '준비 완료!' : '준비'}</Btn>}
          </div>
        </div>
      </div>
      {picking && <MapPicker value={room.map.id} onClose={() => setPicking(false)} onPick={async (m) => { if (await call('room:setMap', m.id)) setPicking(false); }} />}
      {target && (
        <Modal title={target.nickname} icon="profile" onClose={() => setMember(null)} width={320}>
          <div className="col">
            <Btn block size="lg" icon="crown" onClick={() => { setMember(null); void call('room:host', target.id); }}>방장 넘기기</Btn>
            <Btn block size="lg" variant="danger" icon="kick" onClick={() => { setMember(null); void call('room:kick', target.id); }}>내보내기</Btn>
          </div>
        </Modal>
      )}
      {editing && <SettingsModal onClose={() => setEditing(false)} />}
      {showResult && room.lastResult && (
        <Modal title={`지난 결과 · ${room.lastResult.mapName}`} icon="trophy" onClose={() => setShowResult(false)} width={760}>
          <ResultsTable result={room.lastResult} myId={myId} />
        </Modal>
      )}
    </div>
  );
}
