// Shop: try items on a live preview, buy with coins, equip what you own.
import { useMemo, useState } from 'react';
import { Btn, Icon, Modal, TopBar, useCompact } from '../common.tsx';
import { LookPreview } from '../game/LookPreview.tsx';
import { useApp, go, toast, errText, setMe } from '../../state/app.ts';
import { ITEMS, getItem, type Item, type Look, type Slot } from '../../../shared/cosmetics.ts';
import { itemIconURL } from '../../game/art/items.ts';
import { audio } from '../../game/audio/audio.ts';

export const SHOP_TABS: { id: string; name: string; slots: Slot[] }[] = [
  { id: 'color', name: '몸 색', slots: ['color'] },
  { id: 'hat', name: '모자', slots: ['hat'] },
  { id: 'face', name: '얼굴', slots: ['face'] },
  { id: 'trail', name: '트레일', slots: ['trail'] },
  { id: 'furniture', name: '가구', slots: ['furniture'] },
  { id: 'room', name: '벽지 · 바닥', slots: ['wallpaper', 'floor'] },
];

export const RARITY_NAME: Record<Item['rarity'], string> = { common: '일반', rare: '레어', epic: '에픽', legend: '전설' };
const LOOK_SLOTS: Slot[] = ['color', 'hat', 'face', 'trail'];

export function Shop() {
  const me = useApp((s) => s.me);
  const backend = useApp((s) => s.backend);
  const compact = useCompact();
  const [tab, setTab] = useState(() => sessionStorage.getItem('br.shopTab') ?? 'color');
  const [sel, setSel] = useState<string | null>(null);
  const [onlyOwned, setOnlyOwned] = useState(false);
  const [confirm, setConfirm] = useState<Item | null>(null);
  const [busy, setBusy] = useState(false);
  const [trial, setTrial] = useState<Partial<Look>>({});

  const owned = me?.profile.owned ?? {};
  const look = me?.profile.look;
  const preview: Look | null = look ? { ...look, ...trial } : null;
  const t = SHOP_TABS.find((x) => x.id === tab) ?? SHOP_TABS[0];

  const items = useMemo(() => ITEMS.filter((i) => t.slots.includes(i.slot) && (!onlyOwned || (owned[i.id] ?? 0) > 0))
    .sort((a, b) => Number(!!a.special) - Number(!!b.special) || a.price - b.price), [tab, onlyOwned, owned]);

  if (!me || !backend || !look || !preview) return <div className="screen"><TopBar title="상점" icon="shop" /></div>;

  const item = sel ? getItem(sel) ?? null : null;
  const has = (id: string) => (owned[id] ?? 0) > 0;
  const equipped = (it: Item) => LOOK_SLOTS.includes(it.slot) && look[it.slot as keyof Look] === it.id;
  const roomUses = (it: Item) => it.slot === 'wallpaper' ? me.profile.room.wallpaper === it.id : it.slot === 'floor' ? me.profile.room.floor === it.id : false;

  const pick = (it: Item) => {
    setSel(it.id);
    audio.play('click', { vol: 0.5 });
    if (LOOK_SLOTS.includes(it.slot)) setTrial((tr) => ({ ...tr, [it.slot]: it.id }));
  };

  const doBuy = async (it: Item) => {
    setBusy(true);
    try {
      const m = await backend.buy(it.id);
      setMe(m);
      audio.play('buy');
      toast(`${it.name} 구매 완료!`, 'coin');
      setConfirm(null);
    } catch (e) {
      toast(errText(e), 'bad');
    } finally { setBusy(false); }
  };

  const doEquip = async (it: Item) => {
    setBusy(true);
    try {
      if (LOOK_SLOTS.includes(it.slot)) {
        const m = await backend.setLook({ [it.slot]: it.id });
        setMe(m);
        setTrial((tr) => { const n = { ...tr }; delete n[it.slot as keyof Look]; return n; });
      } else if (it.slot === 'wallpaper' || it.slot === 'floor') {
        const m = await backend.saveRoom({ ...me.profile.room, [it.slot]: it.id });
        setMe(m);
      }
      audio.play('ready');
      toast(`${it.name} 적용!`, 'good');
    } catch (e) { toast(errText(e), 'bad'); } finally { setBusy(false); }
  };

  const trialDiff = Object.entries(trial).filter(([k, v]) => look[k as keyof Look] !== v);

  const tips = (cls: string) => (
    <div className={'px sunk col small muted ' + cls} style={{ padding: 12, gap: 6 }}>
      <span>코인은 이렇게 모아요</span>
      <span>· 매일 출석 체크 (연속 출석 보너스)</span>
      <span>· 일일 미션 3개 + 전부 달성 보너스</span>
      <span>· 공방 레이스 (1등 60 · 2등 40 · 3등 30)</span>
      <span>· 유저맵 혼자 완주 (하루 첫 완주 15)</span>
    </div>
  );

  return (
    <div className="screen">
      <TopBar title="상점" icon="shop" right={<Btn size="sm" icon="room" onClick={() => go({ name: 'myroom' })} aria-label="마이룸"><span className="hide-sm">마이룸</span></Btn>} />
      <div className="shop">
        <div className="px col preview" style={{ alignItems: 'stretch' }}>
          <LookPreview look={preview} height={compact ? 112 : 190} />
          {trialDiff.length > 0 ? (
            <div className="row small shop-hint" style={{ justifyContent: 'space-between' }}>
              <span className="gold">미리보기 중</span>
              <Btn size="sm" variant="ghost" icon="undo" onClick={() => setTrial({})}>원래대로</Btn>
            </div>
          ) : <div className="small muted shop-hint">아이템을 누르면 바로 입어볼 수 있어요.</div>}
          {item ? (
            <div className="px sunk col shop-item">
              <div className="row">
                <img src={itemIconURL(item.id, 2)} width={48} height={48} alt="" />
                <div className="col grow" style={{ gap: 2 }}>
                  <b>{item.name}</b>
                  <span className={'small rar-' + item.rarity}>{RARITY_NAME[item.rarity]}{item.size ? ` · ${item.size[0]}×${item.size[1]}칸` : ''}</span>
                </div>
              </div>
              {item.special && <div className="small gold">획득: {item.special}</div>}
              {item.slot === 'furniture' && has(item.id) && <div className="small muted">보유 {owned[item.id]}개 (최대 5개)</div>}
              <ItemAction
                item={item}
                has={has(item.id)}
                equipped={equipped(item) || roomUses(item)}
                coins={me.profile.coins}
                busy={busy}
                onBuy={() => setConfirm(item)}
                onEquip={() => void doEquip(item)}
              />
            </div>
          ) : (
            tips('tips-top')
          )}
        </div>

        <div className="col shop-main">
          <div className="row shop-tools">
            <div className="tabs">
              {SHOP_TABS.map((x) => (
                <button key={x.id} className={'tab' + (tab === x.id ? ' on' : '')} onClick={() => { setTab(x.id); sessionStorage.setItem('br.shopTab', x.id); setSel(null); audio.play('click', { vol: 0.5 }); }}>{x.name}</button>
              ))}
            </div>
            <div className="grow" />
            <label className="row small only-owned" style={{ gap: 6, cursor: 'pointer' }}>
              <input type="checkbox" checked={onlyOwned} onChange={(e) => setOnlyOwned(e.target.checked)} /> 보유한 것만
            </label>
          </div>
          <div className="shop-list">
            {items.length === 0 && <div className="muted" style={{ padding: 30, textAlign: 'center' }}>아직 이 종류의 아이템이 없어요.</div>}
            <div className="item-grid">
              {items.map((it) => {
                const own = has(it.id);
                const eq = equipped(it) || roomUses(it);
                return (
                  <button key={it.id} className={`item px r-${it.rarity}` + (sel === it.id ? ' sel' : '')} onClick={() => pick(it)} onDoubleClick={() => { if (own && !eq) void doEquip(it); }}>
                    <img className="ic" src={itemIconURL(it.id, 2)} alt="" draggable={false} />
                    <span className="small ellipsis" style={{ maxWidth: '100%' }}>{it.name}</span>
                    {eq ? <span className="own">사용 중</span>
                      : own ? <span className="own">{it.slot === 'furniture' ? `보유 ${owned[it.id]}` : '보유'}</span>
                      : it.special ? <span className="small muted"><Icon name="lock" scale={1} /> 특별</span>
                      : <span className="price"><Icon name="coin" scale={1} />{it.price}</span>}
                  </button>
                );
              })}
            </div>
            {tips('tips-end')}
          </div>
        </div>
      </div>

      {confirm && (
        <Modal title="구매 확인" icon="shop" onClose={() => setConfirm(null)} width={340}
          foot={<><Btn onClick={() => setConfirm(null)}>취소</Btn><Btn variant="gold" icon="coin" disabled={busy || me.profile.coins < confirm.price} onClick={() => void doBuy(confirm)}>{confirm.price} 코인으로 구매</Btn></>}>
          <div className="row">
            <img src={itemIconURL(confirm.id, 3)} width={72} height={72} alt="" />
            <div className="col" style={{ gap: 4 }}>
              <b>{confirm.name}</b>
              <span className="small muted">보유 코인 {me.profile.coins.toLocaleString()} → {(me.profile.coins - confirm.price).toLocaleString()}</span>
              {me.profile.coins < confirm.price && <span className="small" style={{ color: 'var(--bad)' }}>코인이 {confirm.price - me.profile.coins} 부족해요.</span>}
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

function ItemAction({ item, has, equipped, coins, busy, onBuy, onEquip }: { item: Item; has: boolean; equipped: boolean; coins: number; busy: boolean; onBuy: () => void; onEquip: () => void }) {
  if (item.slot === 'furniture') {
    return (
      <div className="row">
        {!item.special && <Btn className="grow" variant="gold" icon="coin" disabled={busy || coins < item.price || (has && false)} onClick={onBuy}>{has ? '하나 더 · ' : ''}{item.price}</Btn>}
        {has && <Btn className="grow" icon="room" onClick={() => go({ name: 'myroom' })}>배치하기</Btn>}
      </div>
    );
  }
  if (has) return equipped ? <Btn block disabled icon="check">사용 중</Btn> : <Btn block variant="primary" icon="check" disabled={busy} onClick={onEquip}>{item.slot === 'wallpaper' || item.slot === 'floor' ? '마이룸에 적용' : '착용하기'}</Btn>;
  if (item.special) return <Btn block disabled icon="lock">상점에서 팔지 않아요</Btn>;
  return <Btn block variant="gold" icon="coin" disabled={busy} onClick={onBuy}>{coins < item.price ? `${item.price} (코인 부족)` : `${item.price} 코인으로 구매`}</Btn>;
}
