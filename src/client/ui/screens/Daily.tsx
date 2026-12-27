import { useState } from 'react';
import { Modal, Btn, Icon } from '../common.tsx';
import { useApp, setState, setMe, toast, errText } from '../../state/app.ts';
import { ATTENDANCE_REWARDS, ATTENDANCE_ITEMS, getItem } from '../../../shared/cosmetics.ts';
import { itemIconURL } from '../../game/art/items.ts';
import { audio } from '../../game/audio/audio.ts';

const close = () => setState({ modal: null });

export function AttendanceModal() {
  const me = useApp((s) => s.me);
  const backend = useApp((s) => s.backend);
  const [busy, setBusy] = useState(false);
  if (!me || !backend) return null;
  const a = me.attendance;
  // position inside the current 7-day cycle
  const doneInCycle = a.checkedToday ? ((a.streak - 1) % 7) + 1 : a.streak % 7;
  const todayIdx = a.checkedToday ? doneInCycle - 1 : doneInCycle;

  const check = async () => {
    setBusy(true);
    try {
      const r = await backend.checkIn();
      setMe(r.me);
      audio.play('coin');
      toast(`출석 ${r.streak}일째! +${r.reward} 코인`, 'coin');
      if (r.item) {
        setTimeout(() => { audio.play('levelup'); toast(`특별 보상: ${getItem(r.item!)?.name} 획득!`, 'good'); }, 600);
      }
    } catch (e) {
      toast(errText(e), 'bad');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="출석체크" icon="calendar" onClose={close} width={620}
      foot={<>
        <span className="muted small grow att-note">총 {a.total}일 출석 · 하루라도 빠지면 연속 기록이 1일차부터 다시 시작돼요.</span>
        <Btn variant="gold" icon="gift" disabled={a.checkedToday || busy} onClick={check} sfx={null}>{a.checkedToday ? '내일 또 만나요' : '오늘 출석하기'}</Btn>
      </>}>
      <div className="row" style={{ marginBottom: 12, justifyContent: 'space-between' }}>
        <div>
          <div style={{ fontFamily: 'var(--f-big)', fontSize: 18 }}>{a.streak}일 연속</div>
          <div className="small muted">7일을 채우면 전설 등급 「출석 왕관」을 드려요.</div>
        </div>
        <Icon name="crown" scale={3} />
      </div>
      <div className="att">
        {ATTENDANCE_REWARDS.map((coins, i) => {
          const day = i + 1;
          const done = i < doneInCycle;
          const today = i === todayIdx && !a.checkedToday;
          const item = ATTENDANCE_ITEMS[day];
          return (
            <div key={day} className={'px att-day' + (done ? ' done' : '') + (today ? ' today' : '')}>
              <span className="d">{day}일</span>
              {item ? <img src={itemIconURL(item, 2)} width={48} height={48} alt="" /> : <Icon name="coin" scale={3} />}
              <span className="gold small">+{coins}</span>
              {done && <Icon name="check" tint="#d7ffe9" />}
            </div>
          );
        })}
      </div>
    </Modal>
  );
}

export function MissionsModal() {
  const me = useApp((s) => s.me);
  const backend = useApp((s) => s.backend);
  const [busy, setBusy] = useState<string | null>(null);
  if (!me || !backend) return null;
  const ms = me.missions;
  const allClaimed = ms.list.every((m) => m.claimed);

  const claim = async (id: string) => {
    setBusy(id);
    try {
      const r = await backend.claimMission(id);
      setMe(r.me);
      audio.play('coin');
      toast(`미션 보상 +${r.reward} 코인`, 'coin');
    } catch (e) {
      toast(errText(e), 'bad');
    } finally {
      setBusy(null);
    }
  };

  return (
    <Modal title="오늘의 미션" icon="mission" onClose={close} width={560}>
      <div className="small muted" style={{ marginBottom: 10 }}>미션은 매일 자정(한국 시간)에 바뀌어요. 모두 완료하면 보너스 코인을 더 드려요.</div>
      <div className="col" style={{ gap: 8 }}>
        {ms.list.map((m) => {
          const done = m.progress >= m.goal;
          return (
            <div key={m.id} className="px mission">
              <div className="col" style={{ gap: 6 }}>
                <div className="row" style={{ justifyContent: 'space-between' }}>
                  <span>{m.text}</span>
                  <span className="small muted">{m.progress}/{m.goal}</span>
                </div>
                <div className="prog"><i style={{ width: `${(m.progress / m.goal) * 100}%` }} /></div>
              </div>
              {m.claimed
                ? <span className="green small row" style={{ gap: 4 }}><Icon name="check" tint="#58e6a5" />받음</span>
                : <Btn variant={done ? 'gold' : ''} size="sm" disabled={!done || busy === m.id} onClick={() => claim(m.id)} sfx={null}>
                    <Icon name="coin" />{m.reward}
                  </Btn>}
            </div>
          );
        })}
        <div className="px p2 mission">
          <div>
            <div>전부 완료 보너스</div>
            <div className="small muted">오늘의 미션 3개 보상을 모두 받으면 열려요.</div>
          </div>
          {ms.bonusClaimed
            ? <span className="green small">받음</span>
            : <Btn variant={allClaimed ? 'gold' : ''} size="sm" disabled={!allClaimed || busy === 'all'} onClick={() => claim('all')} sfx={null}><Icon name="gift" />{ms.bonus}</Btn>}
        </div>
      </div>
    </Modal>
  );
}
