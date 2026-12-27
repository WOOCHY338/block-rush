import { useEffect, useState } from 'react';
import { TopBar, Btn, Icon, Diff, MapThumb, fmtMs, fmtDate, Avatar, OfficialMark } from '../common.tsx';
import { useApp, go, toast, errText, setMe } from '../../state/app.ts';
import type { MapFull } from '../../../shared/protocol.ts';
import { REPLAY_RANKS, type RecordRow } from '../../net/backend.ts';
import { DIFFICULTY_NAMES, THEME_NAMES, BGM_NAMES } from '../../../shared/tiles.ts';
import { net } from '../../net/socket.ts';
import { audio } from '../../game/audio/audio.ts';

export function MapDetail({ id }: { id: string }) {
  const backend = useApp((s) => s.backend);
  const me = useApp((s) => s.me);
  const conn = useApp((s) => s.conn);
  const [map, setMap] = useState<MapFull | null>(null);
  const [records, setRecords] = useState<RecordRow[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!backend) return;
    backend.getMap(id).then((r) => { setMap(r.map); setRecords(r.records); }).catch((e) => { toast(errText(e), 'bad'); go({ name: 'maps' }, { replace: true }); });
  }, [backend, id]);

  if (!map) return <div className="screen"><TopBar title="맵 정보" icon="maps" /><div className="empty">불러오는 중...</div></div>;
  const mine = map.authorId === me?.profile.id;

  const like = async () => {
    if (!backend) return;
    try {
      const r = await backend.like(map.id);
      setMap({ ...map, likedByMe: r.liked, likes: r.likes });
      setMe(r.me);
      audio.play(r.liked ? 'coin' : 'click');
    } catch (e) { toast(errText(e), 'bad'); }
  };

  const makeRoom = async () => {
    setBusy(true);
    const r = await net.createRoom({ name: `${map.name} 한 판`, mapId: map.id, maxPlayers: 8, mapMode: 'host' });
    setBusy(false);
    if (!r.ok) toast(r.error ?? '방을 만들지 못했어요.', 'bad');
  };

  return (
    <div className="screen">
      <TopBar title={map.name} icon="maps" />
      <div className="content">
        <div className="wrap" style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 320px', gap: 16 }}>
          <div className="col" style={{ gap: 14 }}>
            <div className="px" style={{ padding: 0 }}>
              <MapThumb map={map} className="thumb" />
            </div>
            <div className="px" style={{ padding: 14 }}>
              <div className="row" style={{ gap: 8, marginBottom: 6 }}>
                <h2 className="grow">{map.name}</h2>
                {map.official && <span className="badge-official">공식</span>}
                {map.status === 'draft' && <span className="badge-draft">임시저장</span>}
              </div>
              <div className="row small" style={{ gap: 12, flexWrap: 'wrap', marginBottom: 10 }}>
                <a href="#" className="cyan" onClick={(e) => { e.preventDefault(); if (!map.official) go({ name: 'profile', userId: map.authorId }); }}>{map.authorName}<OfficialMark id={map.authorId} /></a>
                <span className="row" style={{ gap: 4 }}><Diff d={map.difficulty} />{DIFFICULTY_NAMES[map.difficulty]}</span>
                <span className="muted">{THEME_NAMES[map.theme]}</span>
                <span className="muted row" style={{ gap: 4 }}><Icon name="music" scale={1} />{BGM_NAMES[map.bgm]}</span>
                {map.airJumps > 0 && <span className="gold">공중 점프 가능</span>}
                {(map.dashes ?? 0) > 0 && <span className="gold">대시 가능</span>}
                <span className="dim">{fmtDate(map.createdAt)}</span>
              </div>
              <p className="muted" style={{ margin: 0, whiteSpace: 'pre-wrap', minHeight: 20 }}>{map.description || '설명이 없어요.'}</p>
              {!map.isPublic && map.status === 'published' && <div className="small dim" style={{ marginTop: 6 }}>비공개 맵: 목록에는 보이지 않지만 링크나 공방으로 플레이할 수 있어요.</div>}
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 10 }}>
              {[
                ['play', '플레이', map.plays.toLocaleString()],
                ['heart', '좋아요', map.likes.toLocaleString()],
                ['clock', '평균 완주', map.avgClearMs ? fmtMs(map.avgClearMs) : '-'],
                ['trophy', '최고 기록', map.bestMs ? fmtMs(map.bestMs) : '-'],
              ].map(([ic, label, v]) => (
                <div key={label} className="px" style={{ padding: '10px 12px' }}>
                  <div className="row small muted" style={{ gap: 4 }}><Icon name={ic as 'play'} scale={1} />{label}</div>
                  <div style={{ fontFamily: 'var(--f-big)', fontSize: 16 }}>{v}</div>
                </div>
              ))}
            </div>
          </div>
          <div className="col" style={{ gap: 12 }}>
            <Btn variant="primary" size="lg" icon="play" block onClick={() => go({ name: 'solo', id: map.id })}>혼자 달리기</Btn>
            <Btn size="lg" icon="users" block disabled={!net.available() || busy} onClick={makeRoom}>이 맵으로 방 만들기</Btn>
            <div className="row">
              <Btn className="grow" icon={map.likedByMe ? 'heart' : 'heart_empty'} disabled={map.status !== 'published' || !map.isPublic || (map.official && backend?.mode === 'online')} onClick={like} sfx={null}>{map.likedByMe ? '좋아요 취소' : '좋아요'}</Btn>
              {mine && <Btn className="grow" icon="editor" onClick={() => go({ name: 'editor', id: map.id })}>수정</Btn>}
            </div>
            <div className="px" style={{ padding: 0 }}>
              <div className="modal-head" style={{ fontSize: 13 }}><Icon name="trophy" />명예의 전당<span className="small dim" style={{ marginLeft: "auto", fontSize: 10 }}>리플레이 검증됨</span></div>
              {records.length === 0 && <div className="empty small">아직 완주 기록이 없어요.<br />첫 완주자가 되어 보세요!</div>}
              {records.map((r, i) => (
                <div key={r.userId} className="list-row" style={{ gridTemplateColumns: '24px 28px 1fr auto', cursor: 'default' }}>
                  <span className={i === 0 ? 'gold' : i < 3 ? '' : 'muted'} style={{ fontFamily: 'var(--f-big)' }}>{i + 1}</span>
                  {r.look ? <Avatar look={r.look} scale={1} /> : <span />}
                  <span className={'ell' + (r.userId === me?.profile.id ? ' green' : '')}>{r.nickname}<OfficialMark id={r.userId} /></span>
                  <span style={{ fontFamily: 'var(--f-mono)' }}>{fmtMs(r.ms)}</span>
                  {i < REPLAY_RANKS && r.inputs && (
                    <span className="row" style={{ gridColumn: '3 / -1', gap: 6 }}>
                      <Btn size="sm" icon="play" onClick={() => go({ name: 'replay', id: map.id, userId: r.userId })}>리플레이</Btn>
                      <Btn size="sm" icon="bolt" onClick={() => go({ name: 'solo', id: map.id, ghost: r.userId })}>고스트 대결</Btn>
                    </span>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
