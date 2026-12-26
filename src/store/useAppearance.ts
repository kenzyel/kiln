import { create } from 'zustand';

export const tones = [
  ['Iris','#7464da','#b9a7ff','#9481ff'],
  ['Lagoon','#007a78','#59dfd7','#22c9bb'],
  ['Ocean','#3167bb','#83baff','#549aff'],
  ['Rose','#ad426a','#ff9dc7','#e06ca4'],
  ['Citrus','#966010','#fbd080','#eab057']
];

function applyAppearance(accent: string, motion: string) {
  const root = document.documentElement;
  const [,solid,pale,bright] = tones.find(t => t[0] === accent) ?? tones[0];
  root.style.setProperty('--accent',solid);
  root.style.setProperty('--pale',pale);
  root.style.setProperty('--spark',bright);
  root.dataset.motion = motion;
}

function read(key: string, fallback: string) {
  try { return localStorage.getItem('kiln.' + key) || fallback; }
  catch { return fallback; }
}

function save(key: string, value: string) {
  try { localStorage.setItem('kiln.' + key, value); }
  catch { /* Keep the current session usable when storage is disabled. */ }
}



export const useAppearance = create<{
  accent: string;
  motion: string;
  change: (key: 'accent' | 'motion', value: string) => void;
}>((set,get) => ({
  accent: read('accent','Iris'),
  motion: read('motion','Full'),
  change(key,value) {
    set({[key]: value});
    save(key,value);
    const {accent,motion} = get();
    applyAppearance(accent,motion);
  },
}));

export function initAppearance() {
  const {accent,motion} = useAppearance.getState();
  applyAppearance(accent,motion);
}

export const startTab = () => read('home','chat');
export const saveStartTab = (id: string) => save('home',id);
