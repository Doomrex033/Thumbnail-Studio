/** Verifies that the generated demo media exercises the studio's detectors. */
import path from 'node:path';
import { probeMedia, probeVideo } from '../src/main/video/probe';
import { detectTrimRegions } from '../src/main/video/trim';

const dir = path.join(process.cwd(), 'test-assets');
const main = path.join(dir, 'editable-demo.mp4');

async function mainCheck() {
  const info = await probeVideo(main);
  console.log('main:', `${info.width}x${info.height}`, `${info.duration.toFixed(2)}s`, 'audio:', info.hasAudio);
  if (info.width !== 1280 || info.height !== 720) throw new Error('Demo should be 720p 16:9.');
  if (Math.abs(info.duration - 28) > 0.5) throw new Error('Demo should be about 28 seconds.');
  if (!info.hasAudio) throw new Error('Demo should include a tone/silence audio track.');

  const layers = await Promise.all([
    probeMedia(path.join(dir, 'layer-audio.m4a')),
    probeMedia(path.join(dir, 'layer-video.mp4')),
    probeMedia(path.join(dir, 'layer-image.png'))
  ]);
  for (const layer of layers) {
    console.log('layer:', layer.name, layer.kind, `${layer.duration.toFixed(2)}s`, 'audio:', layer.hasAudio);
  }
  if (layers.find(l => l.kind === 'audio')?.hasAudio !== true) throw new Error('Audio layer is missing.');
  if (layers.find(l => l.kind === 'video')?.hasAudio !== true) throw new Error('Video layer should carry audio.');
  if (layers.find(l => l.kind === 'image')?.hasAudio !== false) throw new Error('Image layer should be silent.');

  const regions = await detectTrimRegions(info, 0.5, -35, 150, 6);
  console.log('detected regions:', regions.length);
  for (const region of regions) {
    console.log(` - ${region.start.toFixed(2)}s -> ${region.end.toFixed(2)}s (${region.type}: ${region.reason})`);
  }
  if (!regions.some(r => r.reason.includes('Dead air'))) throw new Error('No silence was detected.');
  if (!regions.some(r => r.reason.includes('Duplicate'))) throw new Error('No pasted duplicate was detected.');
  if (!regions.some(r => r.reason.includes('Static'))) throw new Error('No static footage was detected.');

  const removed = regions.reduce((sum, r) => sum + Math.max(0, r.end - r.start), 0);
  if (removed / info.duration > 0.9) throw new Error('Safety guard should not remove almost the whole demo.');
  console.log('DEMO VERIFIED');
}

mainCheck().catch(error => {
  console.error(error);
  process.exit(1);
});
