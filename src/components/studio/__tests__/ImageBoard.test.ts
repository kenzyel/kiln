import { expect, it } from 'vitest';
import {readBoard} from '../ImageBoard';
import {soundRequest} from '../sceneSound';
import type {StudioGenerationRecord} from '../../../types/kiln';

it('reads the clean stills and timings from the Kiln gallery record',()=>{
  const scenes=[1,2,3,4,5].map(i=>({still:'panel'+i+'.png',seconds:3,motion:'pan right',sound:'rain'}));
  const record={modelName:'Kiln Storyboard PNG',outputPath:'poster.png',paramsJson:JSON.stringify({version:1,scenes})} as StudioGenerationRecord;
  expect(readBoard(record)?.scenes).toEqual(scenes);
  expect(readBoard({...record,paramsJson:'{}'})).toBeNull();
  expect(readBoard({...record,modelName:'Photo'})).toBeNull();
});

it('creates a new sound graph from the scene cue, independent of the narrator',()=>{
  const request=soundRequest('light rain falling on bamboo leaves',3);
  const graph=JSON.parse(request.customWorkflowJson!);
  expect(graph[3].inputs.text).toBe(request.prompt);
  expect(graph[5].inputs.seconds).toBeGreaterThanOrEqual(3);
  expect(graph[8].class_type).toBe('SaveAudio');
  expect(graph[3].inputs.text).not.toBe(JSON.parse(soundRequest('soft bell',3).customWorkflowJson!)[3].inputs.text);
});
