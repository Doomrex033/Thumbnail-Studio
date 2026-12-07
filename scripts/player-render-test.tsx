/** Renders the preview player markup without a browser to catch JSX regressions. */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { PreviewPlayer } from '../src/renderer/components/PreviewPlayer';
import { keepSegments } from '../src/shared/timeline';
import type { AudioLayer, SubtitleCue, TimelineMark, TrimRegion } from '../src/shared/types';

const duration = 20;
const regions: TrimRegion[] = [
  { start: 2, end: 3, type: 'manual', reason: 'Manual cut' },
  { start: 5, end: 9, type: 'silence', reason: 'Dead air' },
  { start: 12, end: 18, type: 'repeat', reason: 'Duplicate' }
];
const keeps = keepSegments(regions, duration);
const marks: TimelineMark[] = [
  { id: 'mark-1', time: 4 },
  { id: 'mark-2', time: 8 }
];

const layers: AudioLayer[] = [{
  id: 'layer-1',
  name: 'Audio 1',
  muted: false,
  volume: 0.8,
  clips: [{
    id: 'clip-1',
    path: 'C:/media/music.mp3',
    name: 'music.mp3',
    kind: 'audio',
    hasAudio: true,
    mediaDuration: 30,
    start: 1,
    end: 15,
    offset: 2,
    volume: 1
  }]
}, {
  id: 'layer-2',
  name: 'Overlay',
  muted: false,
  volume: 1,
  clips: [{
    id: 'clip-image',
    path: 'C:/media/cover.png',
    name: 'cover.png',
    kind: 'image',
    hasAudio: false,
    mediaDuration: 5,
    start: 1,
    end: 6,
    offset: 0,
    volume: 1
  }]
}, {
  id: 'layer-3',
  name: 'Video',
  muted: false,
  volume: 1,
  clips: [{
    id: 'clip-video',
    path: 'C:/media/video.mp4',
    name: 'video.mp4',
    kind: 'video',
    hasAudio: true,
    mediaDuration: 5,
    start: 0,
    end: 5,
    offset: 0,
    volume: 1
  }]
}, {
  id: 'layer-4',
  name: 'Second video',
  muted: false,
  volume: 1,
  clips: [{
    id: 'clip-second',
    path: 'C:/media/second.mp4',
    name: 'second.mp4',
    kind: 'video',
    hasAudio: true,
    mediaDuration: 4,
    start: 21,
    end: 25,
    offset: 0,
    volume: 1
  }]
}];

const captions: SubtitleCue[] = [
  { id: 'cue-1', start: 0, end: 5, text: 'Preview caption line' }
];

const html = renderToStaticMarkup(
  createElement(PreviewPlayer, {
    src: 'studio-media://file/?path=sample.mp4',
    duration,
    keeps,
    regions,
    excluded: new Set<number>([0]),
    clipIn: 0.5,
    clipOut: 19,
    layers,
    marks,
    captions,
    onAddMark: () => {},
    onUpdateRegion: () => {},
    onTrimEdge: () => {},
    onUpdateClip: () => {},
    onRemoveClip: () => {},
    onUpdateLayer: () => {},
    onRemoveLayer: () => {},
    onAddClip: () => {},
    onDropClip: () => {},
    onAddLayer: () => {},
    resolveMediaUrl: path => `studio-media://file/?path=${encodeURIComponent(path)}`
  })
);

const required = [
  'player-video', 'is-covered', 'trim-track', 'seg-keep', 'seg-remove', 'seg-region-kept',
  'seg-restored-tag', 'trim-handle-start', 'trim-handle-end', 'playhead', 'Auto-trim preview',
  'clip-edge-start', 'clip-edge-end', 'clip-trimmed-left', 'clip-trimmed-right',
  'track-row', 'layer-row', 'track-lane', 'audio-clip', 'clip-handle-start', 'clip-handle-end',
  'timeline-mark', 'legend-mark', 'add-mark-btn', 'Add mark', 'Add layer',
  'clip-kind-image', 'layer-overlay-media', 'cover.png', 'music.mp3',
  'is-full-frame', 'video.mp4', 'second.mp4', '0:25',
  'player-caption', 'Preview caption line'
];
for (const className of required) {
  if (!html.includes(className)) throw new Error(`Missing ${className} in rendered player markup.`);
}
if (!/<img[^>]*class="[^"]*layer-overlay-media is-full-frame[^"]*"/.test(html)) {
  throw new Error('Image layer clips should render as full-frame media.');
}
if (html.includes('player-overlay')) throw new Error('Overlay should not render when sections are kept.');
if ((html.match(/trim-handle-start/g) || []).length !== 2) throw new Error('Only the two active cuts should have start handles.');
if ((html.match(/class="clip-edge/g) || []).length !== 2) throw new Error('Expected one start and one end clip trim handle.');
if ((html.match(/class="timeline-mark"/g) || []).length !== 2) throw new Error('Expected one red line per timeline mark.');
if (html.includes('Add audio layer')) throw new Error('The layer button should be named Add layer.');
console.log('PLAYER RENDER TEST PASSED');
