import { useEffect } from 'react';
import { useApp } from './state/app.ts';
import { Backdrop, Icon } from './ui/common.tsx';
import { Welcome } from './ui/screens/Welcome.tsx';
import { Menu } from './ui/screens/Menu.tsx';
import { Lobby } from './ui/screens/Lobby.tsx';
import { RoomScreen } from './ui/screens/Room.tsx';
import { RaceScreen } from './ui/screens/Race.tsx';
import { MapBrowser } from './ui/screens/MapBrowser.tsx';
import { MapDetail } from './ui/screens/MapDetail.tsx';
import { ReplayScreen } from './ui/screens/Replay.tsx';
import { SoloScreen } from './ui/screens/Solo.tsx';
import { TutorialScreen } from './ui/screens/Tutorial.tsx';
import { EditorScreen } from './ui/screens/Editor.tsx';
import { Profile } from './ui/screens/Profile.tsx';
import { Shop } from './ui/screens/Shop.tsx';
import { MyRoom } from './ui/screens/MyRoom.tsx';
import { SettingsScreen } from './ui/screens/Settings.tsx';
import { DashboardScreen } from './ui/screens/Dashboard.tsx';
import { AttendanceModal, MissionsModal } from './ui/screens/Daily.tsx';

export function App() {
  const screen = useApp((s) => s.screen);
  const toasts = useApp((s) => s.toasts);
  const modal = useApp((s) => s.modal);

  useEffect(() => {
    const prevent = (e: Event) => e.preventDefault();
    window.addEventListener('contextmenu', prevent);
    return () => window.removeEventListener('contextmenu', prevent);
  }, []);

  const fullscreen = screen.name === 'race' || screen.name === 'solo' || screen.name === 'replay' || screen.name === 'tutorial' || screen.name === 'editor';
  let body: React.ReactNode = null;
  switch (screen.name) {
    case 'boot': body = <div className="screen" style={{ display: 'grid', placeItems: 'center' }}><div className="muted">불러오는 중...</div></div>; break;
    case 'welcome': body = <Welcome />; break;
    case 'menu': body = <Menu />; break;
    case 'lobby': body = <Lobby />; break;
    case 'room': body = <RoomScreen />; break;
    case 'race': body = <RaceScreen />; break;
    case 'maps': body = <MapBrowser />; break;
    case 'map': body = <MapDetail id={screen.id} key={screen.id} />; break;
    case 'solo': body = <SoloScreen id={screen.id} ghostId={screen.ghost} key={screen.id + '|' + (screen.ghost ?? '')} />; break;
    case 'replay': body = <ReplayScreen id={screen.id} userId={screen.userId} key={screen.id + '|' + screen.userId} />; break;
    case 'tutorial': body = <TutorialScreen />; break;
    case 'editor': body = <EditorScreen id={screen.id ?? null} key={screen.id ?? 'new'} />; break;
    case 'profile': body = <Profile userId={screen.userId} key={screen.userId ?? 'me'} />; break;
    case 'shop': body = <Shop />; break;
    case 'myroom': body = <MyRoom userId={screen.userId} key={screen.userId ?? 'me'} />; break;
    case 'settings': body = <SettingsScreen />; break;
    case 'dashboard': body = <DashboardScreen />; break;
  }

  return (
    <div className="app">
      {!fullscreen && <Backdrop />}
      {body}
      {modal === 'attendance' && <AttendanceModal />}
      {modal === 'missions' && <MissionsModal />}
      <div className="toasts">
        {toasts.map((t) => (
          <div key={t.id} className={'toast ' + t.kind}>
            {t.kind === 'coin' && <Icon name="coin" />}
            {t.kind === 'good' && <Icon name="check" tint="#58e6a5" />}
            {t.kind === 'bad' && <Icon name="info" tint="#ff6475" />}
            {t.text}
          </div>
        ))}
      </div>
    </div>
  );
}
