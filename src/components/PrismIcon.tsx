const icons = {
chat:<><path d="M2 13.8l.8-3A6 5.6 0 1 1 6 13z"/></>,
code:<><path d="M5 4.7 1.6 8 5 11.3M11 4.7 14.4 8 11 11.3M9.3 2 6.7 14"/></>,
studio:<><path d="M2 5 8 2 14 5 8 8zM2 8l6 3 6-3M2 11l6 3 6-3"/></>,
voice:<><path d="M2 7v2M5 4v8M8 1.5v13M11 5v6M14 6.5v3"/></>,
compare:<><rect x="1.5" y="2.5" width="13" height="11" rx="2"/><path d="M8 3v10"/></>,
benchmark:<><path d="M2 12a6.7 6.7 0 1 1 12 0M8 10l3-4"/></>,
models:<><path d="M8 1.5 14 5v6l-6 3.5L2 11V5zM2 5l6 3.5L14 5M8 8.5v6"/></>,
settings:<><path d="M2 5h3m3 0h6M2 11h6m3 0h3"/><circle cx="6.5" cy="5" r="1.6"/><circle cx="9.5" cy="11" r="1.6"/></>,
web:<><circle cx="8" cy="8" r="6.5"/><ellipse cx="8" cy="8" rx="3" ry="6.5"/><path d="M1.5 8h13"/></>,
image: <><rect x="2" y="2.5" width="12" height="11" rx="1.5"/><circle cx="5.5" cy="6" r="1"/><path d="M2.5 11.5l3.2-3 2.5 2.2 2.1-1.8 3.2 2.6"/></>,
edit: <><path d="M11 2.5l2.5 2.5-7.5 7.5H3.5V10L11 2.5z"/></>,
cutout: <><rect x="2.5" y="2.5" width="7.5" height="7.5" rx="1" strokeDasharray="2 1.5"/><rect x="6" y="6" width="7.5" height="7.5" rx="1"/></>,
enhance: <><path d="M2.5 6V2.5H6M13.5 6V2.5H10M2.5 10v3.5H6M13.5 10v3.5H10"/><path d="M6 6L2.5 2.5M10 6l3.5-3.5M6 10l-3.5 3.5M10 10l3.5 3.5"/></>,
video: <><rect x="2" y="3" width="12" height="10" rx="1.5"/><path d="M6.5 5.8l4 2.2-4 2.2V5.8z"/></>,
animate: <><rect x="2" y="3.5" width="8" height="9" rx="1.2"/><path d="M12 5.5l2 2.5-2 2.5M10 8h4"/></>,
scene: <><rect x="1.5" y="3" width="13" height="10" rx="1.5"/><path d="M6 3v10M10 3v10"/></>,
characters: <><circle cx="8" cy="5.5" r="2.5"/><path d="M3 13.5c.8-2.4 2.6-3.5 5-3.5s4.2 1.1 5 3.5"/></>,
music: <><path d="M6.5 11.5V4l6-1.5v7.5"/><circle cx="4.8" cy="11.8" r="1.7"/><circle cx="10.8" cy="10.3" r="1.7"/></>,
extend: <><rect x="2" y="4" width="6.5" height="8" rx="1"/><path d="M10.5 8h3.5M12 5.8L14.2 8 12 10.2"/></>,
};
const aliases: Record<string, keyof typeof icons> = {
  general:'settings', appearance:'image', backends:'code', engines:'models',
  remote:'voice', agent:'characters', mcp:'scene', data:'studio', loras:'enhance', model3d:'models',
};

export function PrismIcon({ name }: { name: string }) {
  const icon = aliases[name] ?? (name in icons ? name as keyof typeof icons : 'studio');
  return <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none"
    stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round">
    {icons[icon]}
  </svg>;
}
