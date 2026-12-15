import { useEffect, useState } from 'react';
import type {
  ThumbnailCandidate,
  ThumbnailOverlay,
  ThumbnailResult,
  SubtitleCue,
  VideoInfo
} from '../../shared/types';
import { Icon } from './Icons';

interface ThumbnailAiPanelProps {
  video: VideoInfo;
  aiEnabled: boolean;
  cues: SubtitleCue[];
  outputDir: string;
  candidates: ThumbnailCandidate[];
  overlay: ThumbnailOverlay;
  onCandidates: (next: ThumbnailCandidate[]) => void;
  onOverlay: (next: ThumbnailOverlay) => void;
  onResult: (result: ThumbnailResult) => void;
  onNotify: (message: string) => void;
}

function snippetFor(cues: SubtitleCue[], time: number): string {
  const from = Math.max(0, time - 6);
  const to = time + 8;
  return cues
    .filter(cue => cue.end > from && cue.start < to)
    .map(cue => cue.text)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 400);
}

export function ThumbnailAiPanel({
  video,
  aiEnabled,
  cues,
  outputDir,
  candidates,
  overlay,
  onCandidates,
  onOverlay,
  onResult,
  onNotify
}: ThumbnailAiPanelProps) {
  const [selectedId, setSelectedId] = useState('');
  const [busy, setBusy] = useState('');
  const [stage, setStage] = useState('');
  const [percent, setPercent] = useState(0);
  const [error, setError] = useState('');
  const [phrasesBusy, setPhrasesBusy] = useState(false);
  const [composeBusy, setComposeBusy] = useState(false);

  useEffect(() => {
    const unsubscribe = window.studio.onThumbnailCandidatesProgress((nextStage, nextPercent) => {
      setStage(nextStage);
      setPercent(nextPercent);
    });
    return unsubscribe;
  }, []);

  useEffect(() => {
    if (selectedId && candidates.some(candidate => candidate.id === selectedId)) return;
    setSelectedId(candidates[0]?.id ?? '');
  }, [candidates, selectedId]);

  const selected = candidates.find(candidate => candidate.id === selectedId) ?? null;

  async function findFrames() {
    if (busy) return;
    setBusy('find');
    setError('');
    setStage('Finding the best frames…');
    setPercent(0);
    try {
      const found = await window.studio.generateThumbnailCandidates(video.path, outputDir, 6);
      onCandidates(found);
      setSelectedId(found[0]?.id ?? '');
      if (!found.length) setError('No usable frames were found.');
      else onNotify(`Found ${found.length} diverse frames`);
    } catch (cause: any) {
      setError(cause?.message || String(cause));
    } finally {
      setBusy('');
      setStage('');
    }
  }

  async function suggestPhrases() {
    if (phrasesBusy || !aiEnabled || !candidates.length) return;
    setPhrasesBusy(true);
    setError('');
    try {
      const snippets = candidates.map(candidate => snippetFor(cues, candidate.frameTime));
      const phrases = await window.studio.generateThumbnailPhrases(snippets, video.duration);
      if (!phrases.some(Boolean)) {
        onNotify('No local model is available — type overlay text instead.');
        return;
      }
      const next = candidates.map((candidate, index) => ({
        ...candidate,
        overlayText: phrases[index] || candidate.overlayText
      }));
      onCandidates(next);
      const first = next.find(candidate => candidate.overlayText)?.overlayText ?? '';
      if (first) onOverlay({ ...overlay, enabled: true, text: first });
      onNotify('Thumbnail phrases ready');
    } catch (cause: any) {
      setError(cause?.message || String(cause));
    } finally {
      setPhrasesBusy(false);
    }
  }

  async function compose() {
    if (!selected || composeBusy) return;
    setComposeBusy(true);
    setError('');
    try {
      const result = await window.studio.composeThumbnail({
        videoPath: video.path,
        frameTime: selected.frameTime,
        crop: selected.crop,
        overlay,
        outputDir
      });
      onResult(result);
      onNotify('Thumbnail composed');
    } catch (cause: any) {
      setError(cause?.message || String(cause));
    } finally {
      setComposeBusy(false);
    }
  }

  function selectCandidate(candidate: ThumbnailCandidate) {
    setSelectedId(candidate.id);
    onOverlay({
      ...overlay,
      enabled: true,
      text: candidate.overlayText || overlay.text
    });
  }

  return (
    <div className="thumb-ai">
      <div className="row card-actions">
        <button className="btn" onClick={findFrames} disabled={!!busy || composeBusy}>
          <Icon name="sparkles" size={14} />
          {busy === 'find' ? 'Finding…' : candidates.length ? 'Find again' : 'Find best frames'}
        </button>
        {candidates.length > 0 && (
          <button
            className="btn tiny"
            onClick={suggestPhrases}
            disabled={phrasesBusy || composeBusy || !aiEnabled}
            title={aiEnabled ? 'Use the local model to write overlay phrases' : 'Turn AI on in the AI Panel to suggest phrases'}
          >
            {phrasesBusy ? 'Writing phrases…' : 'Suggest phrases'}
          </button>
        )}
      </div>

      {!aiEnabled && (
        <div className="log card-hint">
          AI is off. Finding frames and composing a thumbnail still work; only model-written phrases are disabled.
        </div>
      )}

      {busy === 'find' && (
        <>
          <div className="progress" style={{ marginTop: 10 }}>
            <span style={{ width: `${Math.max(2, percent)}%` }} />
          </div>
          <div className="log card-hint">{stage}</div>
        </>
      )}
      {error && <div className="form-status is-error">{error}</div>}

      {candidates.length > 0 && (
        <>
          <div className="thumb-grid">
            {candidates.map(candidate => (
              <button
                key={candidate.id}
                className={`thumb-cell${candidate.id === selectedId ? ' is-selected' : ''}`}
                onClick={() => selectCandidate(candidate)}
                title={`${Math.round(candidate.score * 100)}% · frame at ${candidate.frameTime.toFixed(1)}s`}
              >
                <img src={window.studio.mediaUrl(candidate.path)} alt={`Candidate at ${candidate.frameTime.toFixed(1)}s`} />
                <span>{Math.round(candidate.score * 100)}%</span>
                {candidate.faceCount > 0 && <em>{candidate.faceCount} face{candidate.faceCount === 1 ? '' : 's'}</em>}
              </button>
            ))}
          </div>

          <div className="thumb-overlay-controls">
            <label className="thumb-toggle">
              <input
                type="checkbox"
                checked={overlay.enabled}
                onChange={event => onOverlay({ ...overlay, enabled: event.target.checked })}
              />
              <span>Overlay text</span>
            </label>
            <textarea
              value={overlay.text}
              onChange={event => onOverlay({ ...overlay, text: event.target.value })}
              rows={2}
              maxLength={80}
              placeholder="3–6 word thumbnail phrase"
            />
            <div className="thumb-overlay-row">
              <label>
                <span>Position</span>
                <select
                  value={overlay.position}
                  onChange={event => onOverlay({ ...overlay, position: event.target.value as ThumbnailOverlay['position'] })}
                >
                  <option value="top">Top</option>
                  <option value="center">Center</option>
                  <option value="bottom">Bottom</option>
                </select>
              </label>
              <label>
                <span>Size</span>
                <input
                  type="range"
                  min={32}
                  max={140}
                  value={overlay.fontSize}
                  onChange={event => onOverlay({ ...overlay, fontSize: Number(event.target.value) || 64 })}
                />
              </label>
            </div>
          </div>

          <div className="row card-actions">
            <button className="btn primary" onClick={compose} disabled={composeBusy || !selected}>
              <Icon name="download" size={14} />
              {composeBusy ? 'Composing…' : 'Generate thumbnail'}
            </button>
          </div>
          <div className="log card-hint">
            Selected frame at {selected ? selected.frameTime.toFixed(1) : '--'}s · 1280×720 JPEG, under 2 MB.
            The overlay stays clear of the progress bar and duration badge.
          </div>
        </>
      )}
    </div>
  );
}
