import { useState } from 'react';
import { Btn, Logo, Avatar } from '../common.tsx';
import { useApp, setMe, go, toast, errText } from '../../state/app.ts';
import { boot, connectRealtime } from '../../boot.ts';
import { defaultLook } from '../../../shared/cosmetics.ts';
import { audio } from '../../game/audio/audio.ts';
import { NICK_MAX, NICK_MIN } from '../../../shared/profile.ts';

export function Welcome() {
  const backend = useApp((s) => s.backend);
  const note = useApp((s) => s.serverNote);
  const auth = backend?.authInfo();
  const online = backend?.mode === 'online';
  // signed in with Google but no profile yet → choose a nickname (prefilled from the Google name)
  const pendingGoogle = online && auth?.kind === 'google' && auth.signedIn;
  const [nick, setNick] = useState(() => (pendingGoogle ? auth?.suggestedNickname ?? '' : ''));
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
      go({ name: 'tutorial' }); // new racers learn the controls first (can be skipped)
    } catch (e) {
      toast(errText(e), 'bad');
    } finally {
      setBusy(false);
    }
  };

  const google = async () => {
    if (!backend || busy) return;
    setBusy(true);
    try {
      await backend.signInWithGoogle(); // navigates away
    } catch (e) {
      toast(errText(e), 'bad');
      setBusy(false);
    }
  };

  const otherAccount = async () => {
    if (!backend) return;
    try { await backend.signOut(); } catch (e) { toast(errText(e), 'bad'); }
    void boot();
  };

  return (
    <div className="screen content center">
      <div className="col" style={{ alignItems: 'center', gap: 18, width: 'min(440px, 100%)' }}>
        <Logo scale={4} />
        <div className="muted">유저가 만든 맵에서 최대 8명이 겨루는 픽셀 플랫포머 레이싱</div>
        <div className="px" style={{ width: '100%', padding: 18 }}>
          {pendingGoogle && (
            <div className="small muted" style={{ marginBottom: 10 }}>
              구글 계정 <span className="cyan">{auth?.email ?? ''}</span>(으)로 로그인했어요. 게임에서 쓸 닉네임을 정해 주세요.
            </div>
          )}
          <div className="row" style={{ gap: 16, alignItems: 'flex-end' }}>
            <div className="px sunk" style={{ padding: 6 }}><Avatar look={look} scale={4} animate /></div>
            <form className="col grow" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
              <div className="field">
                <label htmlFor="nick">닉네임 ({NICK_MIN}~{NICK_MAX}자)</label>
                <input id="nick" className="input" autoFocus maxLength={NICK_MAX} value={nick} onChange={(e) => setNick(e.target.value)} placeholder="레이서 이름" autoComplete="off" />
              </div>
              <Btn variant="primary" size="lg" type="submit" disabled={busy || nick.trim().length < NICK_MIN} icon="play">
                {pendingGoogle ? '이 닉네임으로 시작' : online ? '게스트로 시작' : '시작하기'}
              </Btn>
            </form>
          </div>
          {!pendingGoogle && (
            <div className="col" style={{ gap: 6, marginTop: 14 }}>
              <Btn block disabled={!online || busy} icon="globe" onClick={() => void google()}>Google로 로그인</Btn>
              <div className="small dim">
                {online
                  ? '게스트 계정은 이 브라우저에만 묶여 있어요. 구글로 로그인하면 다른 기기에서도 이어서 할 수 있어요. (게스트로 시작한 뒤 프로필에서 구글 계정을 연결할 수도 있어요.)'
                  : '구글 로그인은 온라인 서버(Supabase)가 설정되어 있을 때만 쓸 수 있어요.'}
              </div>
            </div>
          )}
          {pendingGoogle && (
            <Btn variant="ghost" size="sm" disabled={busy} onClick={() => void otherAccount()}>다른 방법으로 시작 (로그아웃)</Btn>
          )}
        </div>
        {note && <div className="px flat p2 small muted" style={{ padding: '8px 12px', width: '100%' }}>{note}</div>}
        <Btn variant="ghost" size="sm" icon="globe" onClick={() => go({ name: 'settings' })}>온라인 서버 설정</Btn>
      </div>
    </div>
  );
}
