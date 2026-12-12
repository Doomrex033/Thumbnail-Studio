import type {
  AssistantResult,
  ShortCandidate,
  ShortsAnalysis,
  ShortsSettings,
  ShortsState
} from './types';

/**
 * Helpers for the one-click AI panel. The panel still calls the existing
 * shorts / thumbnail / assistant engines; these functions only make the
 * combination deterministic so it can be unit-tested without a video.
 */

export const AUTO_PACKAGE_DEFAULT_SHORTS = 3;
export const AUTO_PACKAGE_MAX_SHORTS = 8;
export const AUTO_PACKAGE_THUMBNAILS = 6;

function clampText(text: string, max: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

/**
 * Pick the text burned into the composed thumbnail. The first AI title reads
 * best on a cover, with the hook and the best short title as fallbacks.
 */
export function overlayTextForThumbnail(
  assistant: AssistantResult | null,
  fallback = ''
): string {
  const source =
    assistant?.titles?.find(title => title.trim().length > 0) ||
    assistant?.hook ||
    fallback;
  return clampText(source ?? '', 36);
}

/** Turn a fresh analysis into persisted Auto-Shorts state with every card approved. */
export function shortsStateFromAnalysis(
  analysis: ShortsAnalysis,
  settings: ShortsSettings
): ShortsState {
  return {
    settings: { ...settings },
    candidates: analysis.candidates.map(candidate => ({
      ...candidate,
      selected: true,
      status: 'idle',
      outputPath: undefined,
      error: undefined
    }))
  };
}

/** The first N approved candidates are rendered by a one-click run. */
export function shortsToRender(candidates: ShortCandidate[], limit: number): ShortCandidate[] {
  const max = Math.max(0, Math.min(AUTO_PACKAGE_MAX_SHORTS, Math.trunc(limit) || 0));
  return candidates.filter(candidate => candidate.selected).slice(0, max);
}

/** Immutable per-candidate status update used by the render loop. */
export function updateShortCandidate(
  state: ShortsState,
  id: string,
  patch: Partial<ShortCandidate>
): ShortsState {
  return {
    ...state,
    candidates: state.candidates.map(candidate =>
      candidate.id === id ? { ...candidate, ...patch } : candidate
    )
  };
}
