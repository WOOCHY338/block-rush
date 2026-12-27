import { useEffect, useState } from 'react';
import { TopBar, Btn, Icon, Diff, MapThumb, fmtMs, fmtNum, fmtDate, OfficialMark } from '../common.tsx';
import { useApp, go, toast, errText } from '../../state/app.ts';
import type { MapSummary } from '../../../shared/protocol.ts';
import { DIFFICULTY_NAMES, THEME_NAMES } from '../../../shared/tiles.ts';
import type { MapQuery, Creator } from '../../net/backend.ts';

type Tab = 'recommended' | 'popular' | 'new' | 'plays' | 'mine' | 'creators';
const TABS: { id: Tab; label: string }[] = [
  { id: 'recommended', label: '추천' },
  { id: 'popular', label: '인기 (주간)' },
  { id: 'new', label: '최신' },
  { id: 'plays', label: '많이 플레이' },
  { id: 'creators', label: '제작자 랭킹' },
  { id: 'mine', label: '내 맵' },
];

export function MapCard({ m, onClick }: { m: MapSummary; onClick: () => void }) {
  return (
    <button className="px map-card" onClick={onClick}>
      <MapThumb map={m} />
      <div className="meta">
        <div className="row" style={{ gap: 6 }}>
          <span className="name ell grow">{m.name}</span>
          {m.official && <span className="badge-official">공식</span>}
          {m.status === 'draft' && <span className="badge-draft">임시저장</span>}
          {m.status === 'published' && !m.isPublic && <span className="badge-private">비공개</span>}
        </div>
        <div className="row small muted" style={{ gap: 8 }}>
          <span className="ell grow">{m.authorName}<OfficialMark id={m.authorId} /></span>
          <Diff d={m.difficulty} />
        </div>
        <div className="row" style={{ gap: 10 }}>
          <span className="stat" title="플레이"><Icon name="play" scale={1} />{fmtNum(m.plays)}</span>
          <span className="stat" title="좋아요"><Icon name={m.likedByMe ? 'heart' : 'heart_empty'} scale={1} />{fmtNum(m.likes)}</span>
          <span className="stat" title="평균 완주"><Icon name="clock" scale={1} />{m.avgClearMs ? fmtMs(m.avgClearMs).slice(0, 5) : '-'}</span>
          <span className="stat grow" style={{ justifyContent: 'flex-end' }}>{THEME_NAMES[m.theme]}</span>
        </div>
      </div>
    </button>
  );
}

export function MapBrowser() {
  const backend = useApp((s) => s.backend);
  const [tab, setTab] = useState<Tab>(() => (sessionStorage.getItem('br.mapsTab') as Tab) || 'recommended');
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [diff, setDiff] = useState(0);
  const [items, setItems] = useState<MapSummary[] | null>(null);
  const [more, setMore] = useState(false);
  const [creators, setCreators] = useState<Creator[]>([]);
  const [page, setPage] = useState(0);
  const PAGE = 24;

  useEffect(() => { sessionStorage.setItem('br.mapsTab', tab); }, [tab]);

  useEffect(() => {
    if (!backend) return;
    let alive = true;
    setItems(null);
    (async () => {
      try {
        if (tab === 'mine') {
          const r = await backend.myMaps();
          if (alive) { setItems(r); setMore(false); }
        } else if (tab === 'creators') {
          const r = await backend.creators();
          if (alive) { setCreators(r); setItems([]); }
        } else {
          const qq: MapQuery = { sort: tab, q: query || undefined, difficulty: diff || undefined, limit: PAGE, offset: page * PAGE };
          const r = await backend.listMaps(qq);
          if (alive) { setItems(r.items); setMore(r.more); }
        }
      } catch (e) {
        if (alive) { setItems([]); toast(errText(e), 'bad'); }
      }
    })();
    return () => { alive = false; };
  }, [backend, tab, query, diff, page]);

  return (
    <div className="screen">
      <TopBar title="유저맵" icon="maps" onBack={() => go({ name: 'menu' })} right={
        <Btn variant="primary" size="sm" icon="plus" onClick={() => go({ name: 'editor', id: null })}>새 맵 만들기</Btn>
      } />
      <div className="content">
        <div className="wrap col" style={{ gap: 14 }}>
          <div className="row" style={{ flexWrap: 'wrap', gap: 10 }}>
            <div className="tabs" role="tablist">
              {TABS.map((t) => (
                <button key={t.id} role="tab" aria-selected={tab === t.id} className={'tab' + (tab === t.id ? ' on' : '')} onClick={() => { setTab(t.id); setPage(0); }}>{t.label}</button>
              ))}
            </div>
            <div className="spacer grow" />
            {tab !== 'mine' && tab !== 'creators' && (
              <form className="row" style={{ gap: 6 }} onSubmit={(e) => { e.preventDefault(); setQuery(q.trim()); setPage(0); }}>
                <select className="input" value={diff} onChange={(e) => { setDiff(Number(e.target.value)); setPage(0); }} aria-label="난이도">
                  <option value={0}>모든 난이도</option>
                  {[1, 2, 3, 4, 5].map((d) => <option key={d} value={d}>{DIFFICULTY_NAMES[d]}</option>)}
                </select>
                <input className="input" style={{ width: 180 }} value={q} onChange={(e) => setQ(e.target.value)} placeholder="맵 이름, 제작자 검색" />
                <Btn icon="search" type="submit" aria-label="검색" />
              </form>
            )}
          </div>

          {tab === 'creators' ? (
            <div className="px">
              <div className="list-head" style={{ gridTemplateColumns: '40px 1fr 80px 80px 80px' }}><span>순위</span><span>제작자</span><span>맵</span><span>좋아요</span><span>플레이</span></div>
              {creators.length === 0 && <div className="empty">아직 공개된 유저 맵이 없어요. 첫 번째 제작자가 되어 보세요!</div>}
              {creators.map((c, i) => (
                <div key={c.id} className="list-row" style={{ gridTemplateColumns: '40px 1fr 80px 80px 80px' }} onClick={() => go({ name: 'profile', userId: c.id })}>
                  <span className={i < 3 ? 'gold' : 'muted'} style={{ fontFamily: 'var(--f-big)' }}>{i + 1}</span>
                  <span>{c.nickname}<OfficialMark id={c.id} /></span>
                  <span>{c.maps}</span>
                  <span className="row" style={{ gap: 4 }}><Icon name="heart" scale={1} />{c.likes}</span>
                  <span>{fmtNum(c.plays)}</span>
                </div>
              ))}
            </div>
          ) : items === null ? (
            <div className="empty">불러오는 중...</div>
          ) : items.length === 0 ? (
            <div className="px empty">
              {tab === 'mine' ? <>
                <Icon name="editor" scale={3} />
                <div>아직 만든 맵이 없어요.</div>
                <Btn variant="primary" icon="plus" onClick={() => go({ name: 'editor', id: null })}>첫 맵 만들기</Btn>
              </> : <div>조건에 맞는 맵이 없어요.</div>}
            </div>
          ) : (
            <>
              {tab === 'mine' && <div className="small muted">임시저장 맵은 이 브라우저에만 저장되고 나만 볼 수 있어요. 테스트 플레이로 완주한 뒤 출시하면 서버에 올라가 다른 유저에게 공개돼요.</div>}
              <div className="map-grid">
                {items.map((m) => <MapCard key={m.id} m={m} onClick={() => go(tab === 'mine' ? { name: 'editor', id: m.id } : { name: 'map', id: m.id })} />)}
              </div>
              {tab !== 'mine' && (page > 0 || more) && (
                <div className="row" style={{ justifyContent: 'center' }}>
                  <Btn size="sm" disabled={page === 0} onClick={() => setPage(page - 1)}>이전</Btn>
                  <span className="muted">{page + 1} 페이지</span>
                  <Btn size="sm" disabled={!more} onClick={() => setPage(page + 1)}>다음</Btn>
                </div>
              )}
            </>
          )}
          {tab === 'mine' && items && items.length > 0 && (
            <div className="small dim">최근 수정: {fmtDate(items[0].updatedAt)}</div>
          )}
        </div>
      </div>
    </div>
  );
}
