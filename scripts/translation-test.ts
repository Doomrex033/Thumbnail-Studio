/**
 * Optional integration check for the bundled offline translation model.
 * It loads the real M2M100 files from `assets/translation` and translates a
 * couple of English captions, so packaging or model regressions are caught.
 * Run with `npm run test:translation` (takes ~30s on first load).
 */
import { translateCues } from '../src/main/video/translate';

async function main() {
  const cues = [
    { id: 'a', start: 0, end: 2, text: 'This is a short test of the offline translator.' },
    { id: 'b', start: 2, end: 4, text: 'The video audio is never changed.' }
  ];

  const hindi = await translateCues(cues, 'en', 'hi', message => {
    if (message.startsWith('Loading') || message.startsWith('Translat')) {
      process.stdout.write(`\r${message.padEnd(60)}`);
    }
  });
  process.stdout.write('\n');

  console.log('EN -> HI', JSON.stringify(hindi.map(cue => cue.text)));
  if (hindi.length !== cues.length) throw new Error('Translation dropped cues.');
  if (hindi.some((cue, index) => cue.start !== cues[index].start || cue.end !== cues[index].end)) {
    throw new Error('Translation changed cue timings.');
  }
  if (!hindi.some(cue => /[\u0900-\u097f]/.test(cue.text))) {
    throw new Error('Hindi output does not contain Devanagari text.');
  }
  if (hindi.some((cue, index) => cue.text === cues[index].text)) {
    throw new Error('Hindi output was not translated.');
  }

  const spanish = await translateCues(cues.slice(0, 1), 'en', 'es');
  console.log('EN -> ES', JSON.stringify(spanish.map(cue => cue.text)));
  if (spanish[0].text.includes('short test of the offline translator')) {
    throw new Error('Spanish output was not translated.');
  }

  console.log('OFFLINE TRANSLATION OK');
}

main().catch(error => {
  console.error('OFFLINE TRANSLATION FAILED', error);
  process.exit(1);
});
