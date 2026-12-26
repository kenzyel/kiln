const paths = {
  pandu: 'M4 3l16 8-7 2-2 8z M16 3v3 M19 7l2-2',
  new: 'M12 4H6a3 3 0 0 0-3 3v11a3 3 0 0 0 3 3h11a3 3 0 0 0 3-3v-6 M9 15l1-4 8.3-8.3a2.12 2.12 0 0 1 3 3L13 14z',
  bara: 'M5 15a4.7 4.7 0 0 1 0-8.5A7 7 0 0 1 18.5 8a4.5 4.5 0 0 1-.5 8.7A5.7 5.7 0 0 1 12.5 21H8a3 3 0 0 1-3-3z M9 12v.7m4-1v.7',
  more: 'M9 6a3 3 0 1 1-6 0 3 3 0 1 1 6 0M21 6a3 3 0 1 1-6 0 3 3 0 1 1 6 0M9 18a3 3 0 1 1-6 0 3 3 0 1 1 6 0M21 18a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15.5 15.5 21 21',
  filter: 'M3 5h18M6 12h12M9 19h6',
  folder: 'M3 18V6a2 2 0 0 1 2-2h5l2 3h6a2 2 0 0 1 2 2v1M3 18l2-6a2 2 0 0 1 2-1.5h13a1.5 1.5 0 0 1 1.5 2l-2.3 6a2 2 0 0 1-2 1.5H5a2 2 0 0 1-2-2z',
  closed: 'M3 18V6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
  add: 'M5 12h14M12 5v14',
  chevron: 'm7 10 5 5 5-5',
  close: 'm6 6 12 12M18 6 6 18',
  options: 'M5 12h.1m6.9 0h.1m6.9 0h.1',
  status: 'M4 7a9 9 0 0 1 17 5m-1 5a9 9 0 0 1-17-5M12 8l4 4-4 4-4-4z',
  settings: 'M10 3h4l1 2 2 1 2-.3 2 3.4-1.4 2v2l1.4 2-2 3.3-2-.4-2 1-1 2h-4l-1-2-2-1-2 .4-2-3.3 1.4-2v-2L3 9.1l2-3.4 2 .3 2-1z M15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
};

export function SidebarIcon({ name }: { name: keyof typeof paths }) {
  return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true"
    strokeWidth={name === 'options' ? 3 : 1.65} strokeLinecap="round" strokeLinejoin="round">
    <path d={paths[name]} />
  </svg>;
}
