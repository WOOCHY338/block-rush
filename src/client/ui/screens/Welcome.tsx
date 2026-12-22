import { useState } from 'react';
import { Btn, Logo, Avatar } from '../common.tsx';
import { useApp, setMe, go, toast, errText } from '../../state/app.ts';
import { connectRealtime } from '../../boot.ts';
import { defaultLook } from '../../../shared/cosmetics.ts';
import { audio } from '../../game/audio/audio.ts';
import { NICK_MAX, NICK_MIN } from '../../../shared/profile.ts';

export function Welcome() {
  const backend = useApp((s) => s.backend);
  const note = useApp((s) => s.serverNote);
  const [nick, setNick] = useState('');
  const [busy, setBusy] = useState(false);
  const [look] = useState(() => defaultLook(Math.floor(Math.random() * 4)));

  const submit = async () => {
    if (!backend || busy) return;
    audio.unlock();
    setBusy(true);
    try {
      const me = await backend.register(nick.trim());
      setMe(me);
      connectRealtime();
      audio.play('levelup');
      toast(`환영해요, ${me.profile.nickname} 님! 시작 선물로 100코인을 드렸어요.`, 'coin');
      go({ name: 'menu' });
      audio.music('menu');
    } catch (e) {
      toast(errText(e), 'bad');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="screen content center">
      <div className="col" style={{ alignItems: 'center', gap: 18, width: 'min(440px, 100%)' }}>
        <Logo scale={4} />
        <div className="muted">유저가 만든 맵에서 최대 8명이 겨루는 픽셀 플랫포머 레이싱</div>
        <div className="px" style={{ width: '100%', padding: 18 }}>
          <div className="row" style={{ gap: 16, alignItems: 'flex-end' }}>
            <div className="px sunk" style={{ padding: 6 }}><Avatar look={look} scale={4} animate /></div>
            <form className="col grow" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
              <div className="field">
                <label htmlFor="nick">닉네임 ({NICK_MIN}~{NICK_MAX}자)</label>
                <input id="nick" className="input" autoFocus maxLength={NICK_MAX} value={nick} onChange={(e) => setNick(e.target.value)} placeholder="레이서 이름" autoComplete="off" />
              </div>
              <Btn variant="primary" size="lg" type="submit" disabled={busy || nick.trim().length < NICK_MIN} icon="play">시작하기</Btn>
            </form>
          </div>
        </div>
        {note && <div className="px flat p2 small muted" style={{ padding: '8px 12px', width: '100%' }}>{note}</div>}
        <Btn variant="ghost" size="sm" icon="globe" onClick={() => go({ name: 'settings' })}>서버 주소 설정</Btn>
      </div>
    </div>
  );
}
