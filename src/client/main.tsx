import 'galmuri/dist/galmuri.css';
import './styles.css';
import './mobile-screens.css';
import './mobile-game.css';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { boot } from './boot.ts';
import { takeAdminKey } from './net/admin.ts';

createRoot(document.getElementById('root')!).render(<App />);
takeAdminKey();
void boot();
