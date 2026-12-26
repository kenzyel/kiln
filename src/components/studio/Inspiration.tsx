import { useEffect, useRef, useState } from 'react';
import { PrismIcon } from '../PrismIcon';

const scenes = [
 ['Event Horizon','Cinematic','A lone explorer in a red cloak beneath a solar eclipse, glacial peaks and drifting mist, cinematic lighting.'],
 ['Orbit 09','Portrait','Close-up of a space pilot, glass helmet, lilac rim light and violet haze, editorial photography.'],
 ['Afterglow','Automotive','Vintage orange sports car speeding over salt flats at dusk, low-angle tracking shot on 35mm film.'],
 ['Hidden Shrine','Illustration','An ancient pagoda in a mossy forest, sunlit red bridge, hand-painted anime background.']
];

export function Inspiration({ onUse }: { onUse: (prompt: string) => void }) {
  const [index, select] = useState(0);
  const [playing, play] = useState(false);
  const [open, toggle] = useState(true);
  const viewer = useRef<HTMLDialogElement>(null);
  const [name, category, prompt] = scenes[index];

  function step(delta: number) {
    select(i => (i + delta + scenes.length) % scenes.length);
  }

  useEffect(() => {
    if (!playing) return;
    const timer = window.setInterval(() => step(1), 6000);
    return () => window.clearInterval(timer);
  }, [playing, index]);

  return (
    <div className="theater">
      <div className="film">
        <div className="filmbar">
          <strong><PrismIcon name="image" />Canvas</strong> / {name}
          <button id="btn-toggle-gallery" aria-expanded={open} onClick={() => toggle(!open)}>
            <PrismIcon name="scene" /> Gallery
          </button>
        </div>
        <div className="frame">
          <i className={'still shot'+index} />
          <div className="filmtext" aria-live="polite">
            <small>0{index+1} / {category} study</small>
            <h2>{name}</h2>
          </div>
          <div className="transport">
            <button data-step="-1" aria-label="Previous artwork" onClick={() => step(-1)}>&lsaquo;</button>
            <button aria-label="Play slideshow" aria-pressed={playing} onClick={() => play(!playing)}>
              {playing ? 'II' : '\u25b6'}
            </button>
            <button data-step="1" aria-label="Next artwork" onClick={() => step(1)}>&rsaquo;</button>
            <span key={index} className={playing ? 'playing' : ''}/>
            <button id="remix" onClick={() => onUse(prompt)}>Use prompt</button>
            <button aria-label="Expand artwork" onClick={() => viewer.current?.showModal()}>
              <PrismIcon name="enhance"/>
            </button>
          </div>
          <span className="sample">SAMPLE</span>
        </div>
      </div>
      {open && (
        <div className="reel">
          <h3>Inspiration <span>04</span></h3>
          <div className="thumbs">
            {scenes.map(([title,kind],i) => (
              <button key={title} aria-label={title} aria-pressed={i===index} onClick={() => select(i)}>
                <i className={'still shot'+i}/><span>{kind}</span>
              </button>
            ))}
          </div>
        </div>
      )}
      <dialog id="viewer" ref={viewer} aria-label={name}>
        <div className={'still shot'+index} />
        <button id="exitview" onClick={() => viewer.current?.close()}>Close</button>
      </dialog>
    </div>
  );
}
