import { describe, expect, it } from 'vitest';
import { changeScene } from '../Storyboard';

const scenes = [false,true,true,false].map((linked, i) => ({
  image:'', motion:'walk', narration:'', linked, seconds:5, still:'', clip:String(i)
}));

describe('storyboard continuity', () => {
  it('invalidates downstream connected clips but preserves an independent cut', () => {
    const updated = changeScene(scenes, 0, {seconds: 4});
    expect(updated.map(s=>s.clip)).toEqual(['','','','3']);
    expect(scenes[0].seconds).toBe(5);
  });
  it('keeps the video when only narration changes', () => {
    expect(changeScene(scenes,0,{narration:'Senja'}).map(s=>s.clip)).toEqual(['0','1','2','3']);
  });
  it('reuses a new clip and invalidates its linked successor', () => {
    expect(changeScene(scenes,1,{clip:'new'}).map(s=>s.clip)).toEqual(['0','new','','3']);
  });
});
