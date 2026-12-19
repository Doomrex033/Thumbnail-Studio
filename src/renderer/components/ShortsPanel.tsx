import { useEffect, useRef, useState } from 'react';
import type {
  CropRect,
  PreviewRangeOptions,
  ShortCandidate,
  ShortsSettings,
  ShortsState,
  SubtitleCue,
  VideoInfo
} from '../../shared/types';
import type { KeepSegment } from '../../shared/timeline';
import { Icon } from './Icons';

interface ShortsPanelProps {
  video: VideoInfo;
  cues: SubtitleCue[];
  keeps: KeepSegment[];
  outputDir: string;
  state: ShortsState;
  onChange: (next: ShortsState) => void;
  onPreview: (start: number, end: number, label: string, options?: PreviewRangeOptions) => void;
  onNotify: (message: string) => void;
}

function fmt(seconds: number): string {
  if (!Number.isFinite(seconds)) return '--';
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

function statusLabel(status: ShortCandidate['status']): string {
  if (status === 'rendering') return 'Rendering';
  if (status === 'done') return 'Done';
  if (status === 'error') return 'Error';
  if (status === 'queued') return 'Queued';
  return 'Ready';
}

function statusClass(status: ShortCandidate['status']): string {
  if (status === 'done') return 'is-done';
  if (status === 'error') return 'is-error';
  if (status === 'rendering' || status === 'queued') return 'is-busy';
  return '';
}

function numberValue(value: string, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function ShortsPanel({
  video,
  cues,
  keeps,
  outputDir,
  state,
  onChange,
  onPreview,
  onNotify
}: ShortsPanelProps) {
  const [analyzing, setAnalyzing] = useState(false);
  const [analysisStage, setAnalysisStage] = useState('');
  const [analysisPercent, setAnalysisPercent] = useState(0);
  const [queueRunning, setQueueRunning] = useState(false);
  const [queueProgress, setQueueProgress] = useState<Record<string, number>>({});
  const [cropPreviews, setCropPreviews] = useState<Record<string, string>>({});
  const [cropLoading, setCropLoading] = useState('');
  const [editingId, setEditingId] = useState('');
  const [editTitle, setEditTitle] = useState('');
  const [error, setError] = useState('');
  const cancelRef = useRef(false);

  useEffect(() => {
    const unsubscribeAnalysis = window.studio.onShortsProgress((stage, percent) => {
      setAnalysisStage(stage);
      setAnalysisPercent(percent);
    });
    const unsubscribeRender = window.studio.onShortRenderProgress(payload => {
      setQueueProgress(previous => ({ ...previous, [payload.id]: payload.percent }));
    });
    return () => {
      unsubscribeAnalysis();
      unsubscribeRender();
    };
  }, []);

  // A new analysis invalidates the cached crops.
  const candidateKey = state.candidates.map(candidate => candidate.id).join('|');
  useEffect(() => {
    setCropPreviews({});
    setEditingId('');
  }, [candidateKey]);

  function patchSettings(patch: Partial<ShortsSettings>) {
    const next = { ...state.settings, ...patch };
    next.minDuration = Math.min(300, Math.max(5, numberValue(String(next.minDuration), state.settings.minDuration)));
    next.maxDuration = Math.min(600, Math.max(next.minDuration, numberValue(String(next.maxDuration), state.settings.maxDuration)));
    next.targetDuration = Math.min(next.maxDuration, Math.max(next.minDuration, numberValue(String(next.targetDuration), state.settings.targetDuration)));
    next.maxCandidates = Math.min(24, Math.max(1, Math.trunc(numberValue(String(next.maxCandidates), state.settings.maxCandidates))));
    onChange({ ...state, settings: next });
  }

  function updateCandidate(id: string, patch: Partial<ShortCandidate>) {
    onChange({
      ...state,
      candidates: state.candidates.map(candidate =>
        candidate.id === id ? { ...candidate, ...patch } : candidate
      )
    });
  }

  async function analyze() {
    if (analyzing || queueRunning) return;
    setAnalyzing(true);
    setError('');
    setAnalysisStage('Preparing analysis…');
    setAnalysisPercent(0);
    try {
      const analysis = await window.studio.analyzeShorts(video.path, cues, state.settings, keeps);
      onChange({
        settings: state.settings,
        candidates: analysis.candidates.map(candidate => ({
          ...candidate,
          selected: true,
          status: 'idle',
          outputPath: undefined,
          error: undefined
        }))
      });
      setCropPreviews({});
      if (!analysis.candidates.length) {
        setError('No strong moments were found. Try a longer target duration or add captions.');
      } else {
        onNotify(
          `Found ${analysis.candidates.length} short candidate${analysis.candidates.length === 1 ? '' : 's'}` +
          (cues.length ? '.' : ' using fixed windows — captions improve ranking.')
        );
      }
      setAnalysisStage('Analysis complete.');
    } catch (cause: any) {
      setError(cause?.message || String(cause));
      setAnalysisStage('');
    } finally {
      setAnalyzing(false);
    }
  }

  async function previewCrop(candidate: ShortCandidate) {
    if (cropLoading) return;
    setCropLoading(candidate.id);
    setError('');
    try {
      let crop: CropRect | null = candidate.crop;
      if (!crop || crop.w < 2 || crop.h < 2) {
        const plan = await window.studio.planShortCrop(video.path, candidate.start, candidate.end, state.settings);
        crop = plan.crop;
        updateCandidate(candidate.id, { crop, faceCount: plan.faceCount });
      }
      const image = await window.studio.shortCropPreview(
        video.path,
        candidate.start,
        crop,
        state.settings.outputProfile
      );
      setCropPreviews(previous => ({ ...previous, [candidate.id]: image }));
    } catch (cause: any) {
      setError(`Could not preview that crop: ${cause?.message || String(cause)}`);
    } finally {
      setCropLoading('');
    }
  }

  async function renderQueue() {
    if (queueRunning) return;
    const selected = state.candidates.filter(candidate => candidate.selected && candidate.status !== 'done');
    if (!selected.length) {
      setError('Approve at least one candidate that has not been rendered yet.');
      return;
    }
    if (!outputDir) {
      setError('Choose an output folder in the Export card first.');
      return;
    }

    cancelRef.current = false;
    setQueueRunning(true);
    setError('');
    setQueueProgress({});
    let working = state.candidates.map(candidate => ({ ...candidate }));

    for (let index = 0; index < selected.length; index += 1) {
      if (cancelRef.current) break;
      const candidate = selected[index];
      working = working.map(item =>
        item.id === candidate.id
          ? { ...item, status: 'rendering', error: undefined, outputPath: undefined }
          : item
      );
      onChange({ settings: state.settings, candidates: working });
      setQueueProgress(previous => ({ ...previous, [candidate.id]: 0 }));
      try {
        const output = await window.studio.renderShort({
          videoPath: video.path,
          candidate,
          settings: state.settings,
          cues,
          outputDir,
          index: index + 1
        });
        working = working.map(item =>
          item.id === candidate.id
            ? { ...item, status: 'done', outputPath: output, error: undefined }
            : item
        );
        onChange({ settings: state.settings, candidates: working });
      } catch (cause: any) {
        const cancelled = cancelRef.current || /cancel|abort/i.test(String(cause?.message || cause));
        working = working.map(item =>
          item.id === candidate.id
            ? { ...item, status: cancelled ? 'idle' : 'error', error: cancelled ? undefined : (cause?.message || String(cause)) }
            : item
        );
        onChange({ settings: state.settings, candidates: working });
        if (cancelled) break;
      }
    }

    setQueueRunning(false);
    cancelRef.current = false;
    setQueueProgress({});
    onNotify('Short render queue finished.');
  }

  async function cancelQueue() {
    if (!queueRunning) return;
    cancelRef.current = true;
    setError('Cancelling the current short…');
    await window.studio.cancelShortRender();
  }

  function beginEdit(candidate: ShortCandidate) {
    setEditingId(candidate.id);
    setEditTitle(candidate.title);
  }

  function commitEdit(candidate: ShortCandidate) {
    const title = editTitle.replace(/\s+/g, ' ').trim().slice(0, 80) || candidate.title;
    updateCandidate(candidate.id, { title });
    setEditingId('');
  }

  const selectedCount = state.candidates.filter(candidate => candidate.selected).length;
  const renderedCount = state.candidates.filter(candidate => candidate.status === 'done').length;

  return (
    <section className="panel inspector-card shorts-panel">
      <div className="panel-head compact">
        <div>
          <span className="eyebrow">Vertical clips</span>
          <h2>Auto-Shorts</h2>
        </div>
        <span className="source-chip">
          {state.candidates.length ? `${state.candidates.length} found` : 'New'}
        </span>
      </div>

      <div className="shorts-settings">
        <label>
          <span>Target</span>
          <input
            type="number"
            min={5}
            max={600}
            value={state.settings.targetDuration}
            onChange={event => patchSettings({ targetDuration: numberValue(event.target.value, state.settings.targetDuration) })}
            disabled={analyzing || queueRunning}
          />
          <em>s</em>
        </label>
        <label>
          <span>Min</span>
          <input
            type="number"
            min={5}
            max={300}
            value={state.settings.minDuration}
            onChange={event => patchSettings({ minDuration: numberValue(event.target.value, state.settings.minDuration) })}
            disabled={analyzing || queueRunning}
          />
          <em>s</em>
        </label>
        <label>
          <span>Max</span>
          <input
            type="number"
            min={5}
            max={600}
            value={state.settings.maxDuration}
            onChange={event => patchSettings({ maxDuration: numberValue(event.target.value, state.settings.maxDuration) })}
            disabled={analyzing || queueRunning}
          />
          <em>s</em>
        </label>
        <label>
          <span>Count</span>
          <input
            type="number"
            min={1}
            max={24}
            value={state.settings.maxCandidates}
            onChange={event => patchSettings({ maxCandidates: numberValue(event.target.value, state.settings.maxCandidates) })}
            disabled={analyzing || queueRunning}
          />
        </label>
      </div>

      <div className="shorts-selects">
        <label>
          <span>Crop</span>
          <select
            value={state.settings.cropMode}
            onChange={event => patchSettings({ cropMode: event.target.value === 'center' ? 'center' : 'face' })}
            disabled={analyzing || queueRunning}
          >
            <option value="face">Face aware</option>
            <option value="center">Center</option>
          </select>
        </label>
        <label>
          <span>Captions</span>
          <select
            value={state.settings.captions ? 'on' : 'off'}
            onChange={event => patchSettings({ captions: event.target.value === 'on' })}
            disabled={analyzing || queueRunning}
          >
            <option value="on">Burned in</option>
            <option value="off">Off</option>
          </select>
        </label>
        <label>
          <span>Style</span>
          <select
            value={state.settings.captionStyle}
            onChange={event => patchSettings({ captionStyle: event.target.value === 'segments' ? 'segments' : 'chunked' })}
            disabled={analyzing || queueRunning || !state.settings.captions}
          >
            <option value="chunked">Chunked (2–4 words)</option>
            <option value="segments">Whole captions</option>
          </select>
        </label>
        <label>
          <span>Size</span>
          <select
            value={state.settings.outputProfile}
            onChange={event => patchSettings({ outputProfile: event.target.value === '720x1280' ? '720x1280' : '1080x1920' })}
            disabled={analyzing || queueRunning}
          >
            <option value="1080x1920">1080 × 1920</option>
            <option value="720x1280">720 × 1280</option>
          </select>
        </label>
      </div>

      <div className="row card-actions">
        <button
          className="btn primary"
          onClick={analyze}
          disabled={analyzing || queueRunning}
          title="Find the strongest self-contained moments in this video"
        >
          <Icon name="sparkles" size={15} />
          {analyzing ? 'Analyzing…' : 'Analyze moments'}
        </button>
      </div>

      {analyzing && (
        <div className="progress" style={{ marginTop: 10 }}>
          <span style={{ width: `${Math.max(2, analysisPercent)}%` }} />
        </div>
      )}
      {analysisStage && <div className="log card-hint">{analysisStage}</div>}
      {error && <div className="form-status is-error">{error}</div>}

      {!cues.length && (
        <div className="log card-hint">
          No captions are loaded. Analysis still works with fixed windows, but generating captions
          scores the hook, pacing and keywords, and gives each short a title.
        </div>
      )}

      {state.candidates.length > 0 && (
        <div className="short-list">
          <div className="shorts-summary">
            <span>{selectedCount} approved · {renderedCount} rendered</span>
            <span className="panel-badge">
              {state.settings.cropMode === 'face' ? 'Face crops' : 'Center crops'}
            </span>
          </div>
          {state.candidates.map((candidate, index) => {
            const preview = cropPreviews[candidate.id];
            const percent = queueProgress[candidate.id];
            return (
              <div className={`short-card${candidate.selected ? ' is-selected' : ''}`} key={candidate.id}>
                <div className="short-card-top">
                  <button
                    className={`short-select${candidate.selected ? ' is-on' : ''}`}
                    onClick={() => updateCandidate(candidate.id, { selected: !candidate.selected })}
                    disabled={queueRunning && candidate.status === 'rendering'}
                    title={candidate.selected ? 'Reject this moment' : 'Approve this moment'}
                  >
                    <Icon name={candidate.selected ? 'check' : 'plus'} size={13} />
                  </button>
                  <div className="short-card-copy">
                    <b>Short {index + 1} · {fmt(candidate.start)}–{fmt(candidate.end)}</b>
                    <span>
                      {Math.round(candidate.duration)}s · score {Math.round(candidate.score * 100)}%
                      {candidate.faceCount > 0 ? ` · ${candidate.faceCount} face${candidate.faceCount === 1 ? '' : 's'}` : ''}
                    </span>
                  </div>
                  <span className={`pill ${statusClass(candidate.status)}`}>{statusLabel(candidate.status)}</span>
                </div>

                {editingId === candidate.id ? (
                  <input
                    className="short-title-input"
                    value={editTitle}
                    autoFocus
                    onChange={event => setEditTitle(event.target.value)}
                    onBlur={() => commitEdit(candidate)}
                    onKeyDown={event => {
                      if (event.key === 'Enter') commitEdit(candidate);
                      if (event.key === 'Escape') setEditingId('');
                    }}
                    maxLength={80}
                  />
                ) : (
                  <button className="short-title" onClick={() => beginEdit(candidate)} title="Click to edit the title">
                    {candidate.title || 'Untitled moment'}
                  </button>
                )}

                <div className="short-reasons">
                  {candidate.reasons.join(' · ')}
                  {candidate.crop ? ` · crop ${candidate.crop.w}×${candidate.crop.h}` : ''}
                </div>

                {preview && <img className="short-crop" src={preview} alt={`Planned crop for short ${index + 1}`} />}

                {candidate.status === 'rendering' && (
                  <div className="progress" style={{ marginTop: 8 }}>
                    <span style={{ width: `${Math.max(2, percent || 0)}%` }} />
                  </div>
                )}
                {candidate.status === 'rendering' && (
                  <div className="short-progress-note">{Math.round(percent || 0)}% rendered</div>
                )}
                {candidate.error && <div className="form-status is-error">{candidate.error}</div>}

                <div className="row short-actions">
                  <button
                    className="btn tiny"
                    onClick={() => onPreview(candidate.start, candidate.end, `Short ${index + 1}`, {
                      short: true,
                      crop: candidate.crop ?? null
                    })}
                  >
                    <Icon name="play" size={12} filled /> Preview
                  </button>
                  <button
                    className="btn tiny"
                    onClick={() => previewCrop(candidate)}
                    disabled={!!cropLoading || queueRunning}
                  >
                    {cropLoading === candidate.id ? 'Preparing…' : preview ? 'Refresh crop' : 'Crop preview'}
                  </button>
                  <button className="btn tiny" onClick={() => beginEdit(candidate)}>Edit title</button>
                  {candidate.outputPath && (
                    <button className="btn tiny" onClick={() => window.studio.showItem(candidate.outputPath!)}>
                      Show file
                    </button>
                  )}
                </div>
              </div>
            );
          })}

          <div className="row card-actions">
            <button
              className="btn primary"
              onClick={renderQueue}
              disabled={queueRunning || !selectedCount}
              title="Render every approved short one at a time"
            >
              <Icon name="download" size={15} />
              {queueRunning ? 'Rendering queue…' : `Render queue (${selectedCount})`}
            </button>
            <button className="btn ghost" onClick={cancelQueue} disabled={!queueRunning}>
              Cancel
            </button>
            {renderedCount > 0 && (
              <button
                className="btn ghost"
                onClick={() => window.studio.openPath(`${outputDir.replace(/[\\/]+$/, '')}/shorts`)}
              >
                Open folder
              </button>
            )}
          </div>
          <div className="log card-hint">
            <b>Preview</b> switches the program monitor to a 9:16 short frame while that moment plays, then
            returns it to the normal horizontal editor view. Shorts render to{' '}
            <b>{outputDir ? `${outputDir.replace(/[\\/]+$/, '')}/shorts` : 'the output folder'}</b>, one at a
            time. Cancel stops the current render and leaves the remaining cards untouched.
          </div>
        </div>
      )}
    </section>
  );
}
