import {it,expect} from 'vitest';
import {orderedBrief,creativeIntent,panelTiming} from '../creativeIntent';

it.each([
  ['Buatkan gambar kucing di taman','image'],
  ['Tolong bikin foto pemandangan','image'],
  ['buatkan aku storyboard 3 panel tentang kuda','storyboard'],
  ['Bikin gambar storyboard tentang kereta','storyboard'],
  ['Jadikan gambar ini video','video'],
  ['Buat gambar ini jadi video','video'],
  ['Tolong ubah foto ini menjadi storyboard','storyboard'],
  ['Buat video dari storyboard tadi','video'],
  ['Buat video 15 detik tentang laut','video'],
  ['/image cat','image'],
  ['/storyboard uji','storyboard'],
  ['Generate a picture of a panda','image'],
])('routes %s', (text,kind)=>expect(creativeIntent(text)?.kind).toBe(kind));

it.each(['Apa itu storyboard?', 'Buat prompt gambar','Tolong buatkan kode untuk edit video','Bagaimana cara buat gambar?', 'Gambar ini bagus tidak?', 'Jangan buat video', 'Tolong buatkan naskah video','/agent read file'])('keeps discussion in chat: %s',text=>expect(creativeIntent(text)).toBeNull());

it('revises an image only with conversation context',()=>{
  expect(creativeIntent('ubah latar jadi malam','image')).toMatchObject({kind:'image',followUp:true});
  expect(creativeIntent('ubah latar jadi malam')).toBeNull();
  expect(creativeIntent('ubah kode ini','image')).toBeNull();
});
it('keeps storyboard duration and rejects invalid sizes',()=>{
  expect(panelTiming('3 panel 10 detik')).toEqual([4,3,3]);
  expect(panelTiming('2 panel 4 detik per panel')).toEqual([4,4]);
  expect(()=>panelTiming('0 panel')).toThrow();
});

it('preserves a numbered list and flags a missing panel',()=>{
  expect(orderedBrief('Fantasy\n1. Fly\n2. Land')).toEqual({header:'Fantasy',actions:['Fly','Land']});
  expect(()=>orderedBrief('1. A\n3. B')).toThrow();
});