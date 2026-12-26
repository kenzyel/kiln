import type { CSSProperties } from 'react';
import { useAppStore } from '../../store/useAppStore';
import { useAppearance, tones, startTab, saveStartTab } from '../../store/useAppearance';
import { MODULE_TABS } from '../shell/CommandRail';

export function Appearance() {
  const theme = useAppStore(s => s.theme);
  const setTheme = useAppStore(s => s.setTheme);
  const { accent, motion, change } = useAppearance();
  return (
    <div className="prefs">
      <h2>Workspace theme</h2>
      <div className="themes">
        {(['light','dark'] as const).map(t => (
          <button key={t} className={'themeTile '+t} aria-pressed={theme===t} onClick={() => setTheme(t)}>
            <div className="mini"><div className="sampleWindow">
              <div><i/><i/><i/><i/></div>
              <div><b/><span/><span/><span/><small/></div>
            </div></div>
            <strong>{t==='light'?'Daylight':'Midnight'}<i/></strong>
          </button>
        ))}
      </div>
      <div className="prefrow">
        <div><strong>Accent color</strong><small>{accent}</small></div>
        <div className="swatches">
          {tones.map(([name,,,color]) => (
            <button key={name} aria-label={name} title={name} aria-pressed={name===accent}
              style={{'--tone':color} as CSSProperties} onClick={() => {
                change('accent',name);
              }}/>
          ))}
        </div>
      </div>
      <div className="prefrow">
        <div>
          <strong>Motion</strong>
          <small>{motion === 'Full' ? 'Ambient motion and transitions' :
            motion === 'Subtle' ? 'Short transitions only' : 'Still interface'}</small>
        </div>
        <div className="paces">
          {['Off','Subtle','Full'].map(mode => (
            <button key={mode} aria-pressed={motion===mode} onClick={() => {
              change('motion',mode);
            }}>{mode}</button>
          ))}
        </div>
      </div>
      <label className="prefrow">
        <div><strong>Start workspace</strong><small>Opens when you launch Kiln</small></div>
        <select id="defaultTab" defaultValue={startTab()} onChange={e => saveStartTab(e.target.value)}>
          {MODULE_TABS.map(t => <option key={t.id} value={t.id}>{t.label}</option>)}
        </select>
      </label>
    </div>
  );
}
