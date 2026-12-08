import { planCrop, planFaceCrop } from '../../shared/crop';
import { analyzeShorts } from '../../shared/scoring';
import type { KeepSegment } from '../../shared/timeline';
import type {
  CropRect,
  ShortCandidate,
  ShortsAnalysis,
  ShortsSettings,
  SubtitleCue,
  VideoInfo
} from '../../shared/types';
import { sampleFaces } from './face';

export const SHORT_PROFILE_SIZE: Record<ShortsSettings['outputProfile'], [number, number]> = {
  '1080x1920': [1080, 1920],
  '720x1280': [720, 1280]
};

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function formatClock(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

function heuristicCandidates(video: VideoInfo, settings: ShortsSettings, keeps: KeepSegment[]): ShortCandidate[] {
  const target = clamp(settings.targetDuration || 30, 5, Math.max(5, video.duration));
  const segments: KeepSegment[] = keeps.length ? keeps : [[0, video.duration]];
  const windows: Array<{ start: number; end: number }> = [];

  for (const [keepStart, keepEnd] of segments) {
    let start = Math.max(0, keepStart);
    while (start + 5 < keepEnd) {
      const end = Math.min(keepEnd, start + target);
      if (end - start >= Math.min(5, keepEnd - start)) windows.push({ start, end });
      start += target;
    }
  }

  const limit = Math.max(1, settings.maxCandidates);
  return windows.slice(0, limit).map((window, index) => ({
    id: `short-${index + 1}`,
    start: window.start,
    end: window.end,
    duration: window.end - window.start,
    score: Math.max(0.3, 0.8 - index * 0.05),
    title: `Moment at ${formatClock(window.start)}`,
    reasons: ['No transcript — fixed window', 'Captions will improve ranking'],
    keywords: [],
    transcript: '',
    faceCount: 0,
    crop: null,
    selected: index < limit,
    status: 'idle'
  }));
}

async function enrichCandidate(
  video: VideoInfo,
  candidate: ShortCandidate,
  settings: ShortsSettings
): Promise<ShortCandidate> {
  try {
    const samples = await sampleFaces(video, candidate.start, candidate.end);
    const faceCount = samples.reduce((max, sample) => Math.max(max, sample.faces.length), 0);
    const [targetW, targetH] = SHORT_PROFILE_SIZE[settings.outputProfile] ?? SHORT_PROFILE_SIZE['1080x1920'];
    const plan = settings.cropMode === 'face'
      ? planFaceCrop(video.width, video.height, targetW, targetH, samples, 0.5, 0.42)
      : { crop: planCrop(video.width, video.height, targetW, targetH, 0.5, 0.42), faceCount: 0, confidence: 0 };
    return {
      ...candidate,
      faceCount,
      crop: plan.crop,
      score: clamp(settings.cropMode === 'face' && faceCount > 0 ? candidate.score + 0.03 : candidate.score, 0, 1)
    };
  } catch {
    return candidate;
  }
}

/** Score candidate windows and add face counts / static crop plans. */
export async function analyzeShortsForVideo(
  video: VideoInfo,
  cues: SubtitleCue[],
  settings: ShortsSettings,
  keeps: KeepSegment[],
  onProgress: (stage: string, percent: number) => void
): Promise<ShortsAnalysis> {
  onProgress('Scoring transcript moments…', 8);
  let analysis = cues.length
    ? analyzeShorts(cues, { settings, keeps, duration: video.duration })
    : {
        candidates: heuristicCandidates(video, settings, keeps),
        keywords: [] as string[],
        diagnostics: { windowsEvaluated: 0, speechRateMedian: 0 }
      };

  if (!analysis.candidates.length && !cues.length) {
    return analysis;
  }

  onProgress('Detecting faces for smart crops…', 25);
  const enriched: ShortCandidate[] = [];
  for (let index = 0; index < analysis.candidates.length; index += 1) {
    enriched.push(await enrichCandidate(video, analysis.candidates[index], settings));
    onProgress(
      `Checking faces in candidate ${index + 1} of ${analysis.candidates.length}…`,
      25 + Math.round((70 * (index + 1)) / Math.max(1, analysis.candidates.length))
    );
  }

  analysis = { ...analysis, candidates: enriched };
  onProgress('Short candidates ready.', 100);
  return analysis;
}

/** Plan the crop for one candidate at render time (uses cached face samples). */
export async function planShortCrop(
  video: VideoInfo,
  start: number,
  end: number,
  settings: ShortsSettings
): Promise<{ crop: CropRect; faceCount: number; confidence: number }> {
  const [targetW, targetH] = SHORT_PROFILE_SIZE[settings.outputProfile] ?? SHORT_PROFILE_SIZE['1080x1920'];
  if (settings.cropMode !== 'face') {
    return { crop: planCrop(video.width, video.height, targetW, targetH, 0.5, 0.42), faceCount: 0, confidence: 0 };
  }
  const samples = await sampleFaces(video, start, end);
  return planFaceCrop(video.width, video.height, targetW, targetH, samples, 0.5, 0.42);
}
