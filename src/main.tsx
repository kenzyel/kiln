import { getCurrentWindow } from '@tauri-apps/api/window';
import { isTauriRuntime } from './lib/ipc';
import { Pandu } from './components/chat/Pandu';
import { initAppearance, startTab } from './store/useAppearance';
import { useAppStore } from './store/useAppStore';
import { MODULE_TABS } from './components/shell/CommandRail';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/app.css';
import './styles/prism.css';
import App from './App';

initAppearance();
const overlay=isTauriRuntime() && getCurrentWindow().label==='pandu';
if(overlay) document.documentElement.classList.add('pandu-host');
const home = startTab();
const initialTab = MODULE_TABS.find(t => t.id === home);
if (initialTab) useAppStore.getState().setActiveTab(initialTab.id);
createRoot(document.getElementById('root')!).render(
  <StrictMode>{overlay?<Pandu native close={()=>void getCurrentWindow().close()}/>:<App/>}</StrictMode>
);
