/** Unit checks for the keep/remove timeline math used by the preview player. */
import {
  audioMixSegments,
  extensionAudioSegments,
  extensionDuration,
  extensionVisualSegments,
  outputTimeAt,
  visualMixSegments
} from '../src/shared/audio';
import { isTimeKept, keepAt, keepSegments, snapToKeep, totalKept } from '../src/shared/timeline';
import type { AudioLayer, TrimRegion } from '../src/shared/types';

const duration = 20;
const regions: TrimRegion[] = [
  { start: 5, end: 9, type: 'silence', reason: 'Dead air' },
  { start: 12, end: 18, type: 'repeat', reason: 'Duplicate' }
];

const keeps = keepSegments(regions, duration);
console.log('keeps:', keeps);
if (JSON.stringify(keeps) !== JSON.stringify([[0, 5], [9, 12], [18, 20]])) {
  throw new Error('keepSegments returned unexpected ranges.');
}
if (totalKept(keeps) !== 10) throw new Error('totalKept should be 10 seconds.');

if (!isTimeKept(keeps, 3)) throw new Error('3s should be kept.');
if (isTimeKept(keeps, 6)) throw new Error('6s should be removed.');
if (isTimeKept(keeps, 15)) throw new Error('15s should be removed.');

if (snapToKeep(keeps, 6, duration) !== 9) throw new Error('Seeking into removed 6s should snap to 9s.');
if (snapToKeep(keeps, 14, duration) !== 18) throw new Error('Seeking into removed 14s should snap to 18s.');
if (snapToKeep(keeps, 4, duration) !== 4) throw new Error('Seeking to kept 4s should not move.');

if (keepAt(keeps, 10)?.[0] !== 9) throw new Error('10s should be inside the second kept range.');

const noTrims = keepSegments([], duration);
if (JSON.stringify(noTrims) !== JSON.stringify([[0, 20]])) throw new Error('No trims should keep the whole video.');

const everything: TrimRegion[] = [{ start: 0, end: 20, type: 'silence', reason: 'All' }];
if (keepSegments(everything, duration).length !== 0) throw new Error('Removing everything should leave no keeps.');

const withManual = keepSegments([
  ...regions,
  { start: 2, end: 3, type: 'manual', reason: 'Manual cut' }
], duration);
console.log('with manual cut:', withManual);
if (JSON.stringify(withManual) !== JSON.stringify([[0, 2], [3, 5], [9, 12], [18, 20]])) {
  throw new Error('Manual cuts should split the keep ranges.');
}

// Extra-layer audio must land on the trimmed output timeline.
if (outputTimeAt(keeps, 3) !== 3) throw new Error('Output time inside the first keep range is wrong.');
if (outputTimeAt(keeps, 10) !== 6) throw new Error('Output time inside the second keep range is wrong.');
if (outputTimeAt(keeps, 6) !== null) throw new Error('Removed source time should have no output time.');

const layers: AudioLayer[] = [{
  id: 'layer-1',
  name: 'Audio 1',
  muted: false,
  volume: 0.5,
  clips: [{
    id: 'clip-1',
    path: 'music.mp3',
    name: 'music.mp3',
    kind: 'audio',
    hasAudio: true,
    mediaDuration: 30,
    start: 2,
    end: 10,
    offset: 1,
    volume: 1
  }]
}];

const mixed = audioMixSegments(layers, keeps);
console.log('audio mix segments:', mixed);
if (mixed.length !== 2) throw new Error('One layer clip should split into two kept output slices.');
if (mixed[0].outputStart !== 2 || mixed[0].mediaStart !== 1 || mixed[0].duration !== 3) {
  throw new Error('First audio slice should map to output 2s with media in-point 1s.');
}
if (mixed[1].outputStart !== 5 || mixed[1].mediaStart !== 8 || mixed[1].duration !== 1) {
  throw new Error('Second audio slice should map to output 5s with media in-point 8s.');
}
if (Math.abs(mixed[0].gain - 0.5) > 0.0001) throw new Error('Layer gain should combine with clip gain.');

const muted = audioMixSegments([{ ...layers[0], muted: true }], keeps);
if (muted.length !== 0) throw new Error('Muted layers should not produce audio segments.');

// Picture layers map onto the same kept output ranges, but mute must not hide them.
const visualLayers: AudioLayer[] = [{
  id: 'layer-image',
  name: 'Image',
  muted: true,
  volume: 1,
  clips: [{
    id: 'clip-image',
    path: 'cover.png',
    name: 'cover.png',
    kind: 'image',
    hasAudio: false,
    mediaDuration: 10,
    start: 1,
    end: 11,
    offset: 0,
    volume: 1
  }]
}];
const visuals = visualMixSegments(visualLayers, keeps);
console.log('visual mix segments:', visuals);
if (visuals.length !== 2) throw new Error('One picture clip should split into two kept output slices.');
if (visuals[0].kind !== 'image' || visuals[0].outputStart !== 1 || visuals[0].mediaStart !== 0 || visuals[0].duration !== 4) {
  throw new Error('First picture slice should map to output 1s with media in-point 0s.');
}
if (visuals[1].outputStart !== 5 || visuals[1].mediaStart !== 8 || visuals[1].duration !== 2) {
  throw new Error('Second picture slice should map to output 5s with media in-point 8s.');
}

// Media placed after the main video keeps the timeline going past its end.
const baseEnd = keeps[keeps.length - 1][1];
const extensionLayers: AudioLayer[] = [{
  id: 'layer-after',
  name: 'Second video',
  muted: false,
  volume: 1,
  clips: [{
    id: 'clip-after',
    path: 'second.mp4',
    name: 'second.mp4',
    kind: 'video',
    hasAudio: true,
    mediaDuration: 8,
    start: baseEnd + 1,
    end: baseEnd + 5,
    offset: 2,
    volume: 1
  }]
}, {
  id: 'layer-image-after',
  name: 'Full-screen image',
  muted: false,
  volume: 1,
  clips: [{
    id: 'clip-image-after',
    path: 'cover.png',
    name: 'cover.png',
    kind: 'image',
    hasAudio: false,
    mediaDuration: 10,
    start: baseEnd + 5,
    end: baseEnd + 9,
    offset: 0,
    volume: 1
  }]
}];
const extension = extensionDuration(extensionLayers, baseEnd);
console.log('extension:', extension);
if (extension !== 9) throw new Error('A clip ending 9s after the main video should extend output by 9s.');

const extensionVisuals = extensionVisualSegments(extensionLayers, baseEnd, 10);
if (extensionVisuals.length !== 2) throw new Error('Expected one extension video and one extension image segment.');
if (extensionVisuals[0].outputStart !== 11 || extensionVisuals[0].duration !== 4 ||
    extensionVisuals[0].mediaStart !== 2 || extensionVisuals[0].kind !== 'video') {
  throw new Error('Extension video should start 1s after the main video with the correct media in-point.');
}
if (extensionVisuals[1].outputStart !== 15 || extensionVisuals[1].duration !== 4 ||
    extensionVisuals[1].mediaStart !== 0 || extensionVisuals[1].kind !== 'image') {
  throw new Error('Extension image should follow the video on the extended output timeline.');
}

const extensionAudio = extensionAudioSegments(extensionLayers, baseEnd, 10);
if (extensionAudio.length !== 1) throw new Error('Expected one extension audio segment.');
if (extensionAudio[0].outputStart !== 11 || extensionAudio[0].duration !== 4) {
  throw new Error('Extension audio should follow the extended output timeline.');
}

console.log('TIMELINE TEST PASSED');
