import { useState, useSyncExternalStore } from 'react';
import { TopBar, Btn, Check, Icon } from '../common.tsx';
import { useApp, toast, errText, setMe, getState } from '../../state/app.ts';
import { settings } from '../../state/settings.ts';
import { audio } from '../../game/audio/audio.ts';
import { supabaseOverride, supabaseBuildConfig, supabaseConfig, setSupabaseOverride, testSupabase } from '../../net/supabase.ts';
import { boot } from '../../boot.ts';
import { NICK_MAX } from '../../../shared/profile.ts';

function Slider({ label, value, onChange }: { label: string; value: number; onChange: (v: number) => void }) {
  return (
    <div className="field">
      <label>{label} <span className="dim">{Math.round(value * 100)}</span></label>
      <input type="range" min={0} max={100} value={Math.round(value * 100)} onChange={(e) => onChange(Number(e.target.value) / 100)} style={{ accentColor: '#55ddf5' }} />
    </div>
  );
}

export function SettingsScreen() {
  const s = useSyncExternalStore(settings.subscribe, settings.get);
  const me = useApp((st) => st.me);
  const backend = useApp((st) => st.backend);
  const [vol, setVol] = useState(audio.getVolumes());
  const [sbUrl, setSbUrl] = useState(() => supabaseConfig()?.url ?? '');
  const [sbKey, setSbKey] = useState(() => supabaseOverride()?.anonKey ?? '');
  const [nick, setNick] = useState(me?.profile.nickname ?? '');
  const [testing, setTesting] = useState(false);
  const build = supabaseBuildConfig();
  const custom = supabaseOverride();
  const active = supabaseConfig();

  const setV = (p: Partial<typeof vol>) => { audio.setVolumes(p); setVol(audio.getVolumes()); };
  const cfgInput = () => ({ url: sbUrl, anonKey: sbKey || (build && sbUrl.trim().replace(/\/+$/, '') === build.url ? build.anonKey : '') });
  const testServer = async () => {
    setTesting(true);
    const r = await testSupabase(cfgInput());
    setTesting(false);
    toast(r.ok ? '연결 성공! BLOCK RUSH 스키마가 설치되어 있어요.' : r.error ?? '연결하지 못했어요.', r.ok ? 'good' : 'bad');
    return r.ok;
  };
  const applyServer = async () => {
    if (!(await testServer())) return;
    setSupabaseOverride(cfgInput());
    void boot();
  };
  const resetServer = () => {
    setSupabaseOverride(null);
    setSbUrl(build?.url ?? '');
    setSbKey('');
    toast(build ? '기본 서버 설정으로 되돌렸어요.' : '서버 설정을 지웠어요. 오프라인 모드로 실행돼요.', 'good');
    void boot();
  };

  return (
    <div className="screen">
      <TopBar title="설정" icon="settings" />
      <div className="content">
        <div className="wrap" style={{ maxWidth: 720, display: 'grid', gap: 16 }}>
          {me && (
            <div className="px" style={{ padding: 14 }}>
              <div className="sec-title"><Icon name="profile" />계정</div>
              <form className="row" onSubmit={async (e) => {
                e.preventDefault();
                try { setMe(await getState().backend!.rename(nick)); toast('닉네임을 바꿨어요.', 'good'); } catch (er) { toast(errText(er), 'bad'); }
              }}>
                <input className="input grow" maxLength={NICK_MAX} value={nick} onChange={(e) => setNick(e.target.value)} />
                <Btn type="submit" disabled={nick === me.profile.nickname}>닉네임 변경</Btn>
              </form>
              <div className="small dim" style={{ marginTop: 8 }}>
                {backend?.mode === 'online'
                  ? '계정은 이 브라우저의 게스트 로그인으로 유지돼요. 브라우저 데이터를 지우면 계정에 다시 접속할 수 없어요. 임시저장 맵도 이 브라우저에만 저장돼요.'
                  : '오프라인 모드의 진행 상황은 이 브라우저에만 저장돼요.'}
              </div>
            </div>
          )}
          <div className="px" style={{ padding: 14 }}>
            <div className="sec-title"><Icon name="sound" />사운드</div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 14 }}>
              <Slider label="전체" value={vol.master} onChange={(v) => setV({ master: v })} />
              <Slider label="효과음" value={vol.sfx} onChange={(v) => { setV({ sfx: v }); audio.play('jump'); }} />
              <Slider label="배경음악" value={vol.music} onChange={(v) => setV({ music: v })} />
            </div>
          </div>
          <div className="px" style={{ padding: 14 }}>
            <div className="sec-title"><Icon name="bolt" />게임 화면</div>
            <div className="col" style={{ gap: 10 }}>
              <Check on={s.shake} onChange={(v) => settings.set({ shake: v })}>화면 흔들림</Check>
              <Check on={s.flash} onChange={(v) => settings.set({ flash: v })}>화면 번쩍임 효과</Check>
              <Check on={s.afterimage} onChange={(v) => settings.set({ afterimage: v })}>고속 이동 잔상</Check>
              <Check on={s.names} onChange={(v) => settings.set({ names: v })}>다른 플레이어 이름 표시</Check>
              <Check on={s.fps} onChange={(v) => settings.set({ fps: v })}>FPS 표시</Check>
              <div className="row"><span className="label" style={{ width: 90 }}>시야</span><div className="seg"><Btn size="sm" on={s.zoom === 'near'} onClick={() => settings.set({ zoom: 'near' })}>기본</Btn><Btn size="sm" on={s.zoom === 'far'} onClick={() => settings.set({ zoom: 'far' })}>넓게</Btn></div></div>
              <div className="row"><span className="label" style={{ width: 90 }}>터치 버튼</span><div className="seg">{(['auto', 'on', 'off'] as const).map((m) => <Btn key={m} size="sm" on={s.touch === m} onClick={() => settings.set({ touch: m })}>{m === 'auto' ? '자동' : m === 'on' ? '항상' : '끄기'}</Btn>)}</div></div>
            </div>
          </div>
          <div className="px" style={{ padding: 14 }}>
            <div className="sec-title"><Icon name="globe" />온라인 서버 (Supabase)</div>
            <div className="small muted" style={{ marginBottom: 8 }}>
              계정, 유저맵, 랭킹은 Supabase에 저장되고, 공방 레이스는 방장의 컴퓨터에 직접(P2P) 연결해서 진행돼요.
              {build ? ' 기본 서버가 설정된 빌드예요. 다른 프로젝트를 쓰려면 주소와 anon 키를 입력하세요.' : ' Supabase 프로젝트 주소와 anon(public) 키를 입력하세요.'}
            </div>
            <div className="col" style={{ gap: 8 }}>
              <input className="input" value={sbUrl} onChange={(e) => setSbUrl(e.target.value)} placeholder="https://xxxx.supabase.co" autoComplete="off" spellCheck={false} />
              <input className="input" value={sbKey} onChange={(e) => setSbKey(e.target.value)} placeholder={build && !custom ? 'anon 키 (비워 두면 기본 키 사용)' : 'anon public 키 (eyJ...)'} autoComplete="off" spellCheck={false} />
              <div className="row" style={{ flexWrap: 'wrap' }}>
                <Btn disabled={testing} onClick={() => void testServer()}>{testing ? '확인 중...' : '연결 테스트'}</Btn>
                <Btn variant="primary" disabled={testing} onClick={() => void applyServer()}>저장하고 연결</Btn>
                {custom && <Btn variant="ghost" onClick={resetServer}>{build ? '기본값으로' : '설정 지우기'}</Btn>}
              </div>
            </div>
            <div className="small dim" style={{ marginTop: 6 }}>
              현재: {backend?.mode === 'online' && active ? `온라인 (${active.url.replace(/^https?:\/\//, '')}${custom ? ', 사용자 설정' : ''})` : '오프라인 모드'}
            </div>
          </div>
          <div className="px flat p2 small muted" style={{ padding: 12 }}>
            조작: <span className="kbd">A</span><span className="kbd">D</span> 또는 <span className="kbd">←</span><span className="kbd">→</span> 이동 · <span className="kbd">Space</span><span className="kbd">W</span><span className="kbd">↑</span> 점프 (길게 누르면 높이) · 혼자 달리기에서 <span className="kbd">R</span> 재시작, <span className="kbd">Esc</span> 일시정지
          </div>
        </div>
      </div>
    </div>
  );
}
