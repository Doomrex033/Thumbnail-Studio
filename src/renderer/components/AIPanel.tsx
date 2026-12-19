import { useEffect, useRef, useState } from 'react';
import type {
  AppSettings,
  AssistantResult,
  ModelPackInfo,
  SettingsPatch,
  ShortsState,
  SubtitleCue,
  ThumbnailCandidate,
  ThumbnailOverlay,
  ThumbnailResult,
  VideoInfo
} from '../../shared/types';
import type { KeepSegment } from '../../shared/timeline';
import { DEFAULT_THUMBNAIL_OVERLAY } from '../../shared/project';
import {
  AUTO_PACKAGE_DEFAULT_SHORTS,
  AUTO_PACKAGE_MAX_SHORTS,
  AUTO_PACKAGE_THUMBNAILS,
  overlayTextForThumbnail,
  shortsStateFromAnalysis,
  shortsToRender,
  updateShortCandidate
} from '../../shared/ai-package';
import { Icon } from './Icons';

interface AIPanelProps {
  video: VideoInfo;
  cues: SubtitleCue[];
  keeps: KeepSegment[];
  outputDir: string;
  settings: AppSettings | null;
  onSettings: (next: AppSettings) => void;
  shorts: ShortsState;
  onShorts: (next: ShortsState) => void;
  assistant: AssistantResult | null;
  onAssistant: (next: AssistantResult | null) => void;
  thumbnailCandidates: ThumbnailCandidate[];
  onThumbnailCandidates: (next: ThumbnailCandidate[]) => void;
  thumbnailOverlay: ThumbnailOverlay;
  onThumbnailOverlay: (next: ThumbnailOverlay) => void;
  onThumbnail: (next: ThumbnailResult) => void;
  onCaptions: (cues: SubtitleCue[]) => void;
  onUseTitle: (title: string) => void;
  onNotify: (message: string) => void;
}

type Phase = 'idle' | 'captions' | 'analyze' | 'metadata' | 'thumbnails' | 'compose' | 'render';
type Tone = 'clear' | 'energetic' | 'technical' | 'friendly';

const TONE_LABELS: Record<Tone, string> = {
  clear: 'Clear',
  energetic: 'Energetic',
  technical: 'Technical',
  friendly: 'Friendly'
};

function copyText(text: string): Promise<void> {
  return navigator.clipboard.writeText(text);
}

function clampShortCount(value: number): number {
  if (!Number.isFinite(value)) return AUTO_PACKAGE_DEFAULT_SHORTS;
  return Math.max(0, Math.min(AUTO_PACKAGE_MAX_SHORTS, Math.trunc(value)));
}

/**
 * One-click "make everything" panel. It only coordinates the existing local
 * engines: captions -> shorts analysis -> metadata -> thumbnail -> renders.
 * Captions and analysis finish before the model is loaded, and the thumbnail
 * and render handlers unload it before their ffmpeg work starts.
 */
export function AIPanel({
  video,
  cues,
  keeps,
  outputDir,
  settings,
  onSettings,
  shorts,
  onShorts,
  assistant,
  onAssistant,
  thumbnailCandidates,
  onThumbnailCandidates,
  thumbnailOverlay,
  onThumbnailOverlay,
  onThumbnail,
  onCaptions,
  onUseTitle,
  onNotify
}: AIPanelProps) {
  const [packs, setPacks] = useState<ModelPackInfo[]>([]);
  const [selectedModel, setSelectedModel] = useState('');
  const [tone, setTone] = useState<Tone>('clear');
  const [language, setLanguage] = useState('English');
  const [shortCount, setShortCount] = useState(AUTO_PACKAGE_DEFAULT_SHORTS);
  const [renderShorts, setRenderShorts] = useState(true);
  const [importing, setImporting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState('');
  const [percent, setPercent] = useState(0);
  const [error, setError] = useState('');
  const [rendered, setRendered] = useState(0);
  const [copied, setCopied] = useState('');
  const [apiKeyDraft, setApiKeyDraft] = useState('');
  const [customNameDraft, setCustomNameDraft] = useState(settings?.customApiName ?? 'Other API');
  const [customEndpointDraft, setCustomEndpointDraft] = useState(settings?.customApiEndpoint ?? '');
  const [customModelDraft, setCustomModelDraft] = useState(settings?.customApiModel ?? '');
  const [customAuthDraft, setCustomAuthDraft] = useState(settings?.customApiAuthHeader ?? 'bearer');

  const phaseRef = useRef<Phase>('idle');
  const videoRef = useRef(video);
  const renderRef = useRef({ index: 0, count: 1 });
  const cancelledRef = useRef(false);

  const aiEnabled = settings?.aiEnabled ?? false;
  const aiProvider = settings?.aiProvider ?? 'google';
  const hasGoogleKey = settings?.hasGoogleApiKey ?? false;
  const hasCustomKey = settings?.hasCustomApiKey ?? false;
  const customReady = hasCustomKey && Boolean(customEndpointDraft.trim()) && Boolean(customModelDraft.trim());
  const cloudReady = aiProvider === 'google' ? hasGoogleKey : aiProvider === 'custom' ? customReady : true;

  useEffect(() => { videoRef.current = video; }, [video]);
  useEffect(() => {
    // Keys are never returned by the app, so the field always starts empty.
    setApiKeyDraft('');
    setCustomNameDraft(settings?.customApiName ?? 'Other API');
    setCustomEndpointDraft(settings?.customApiEndpoint ?? '');
    setCustomModelDraft(settings?.customApiModel ?? '');
    setCustomAuthDraft(settings?.customApiAuthHeader ?? 'bearer');
  }, [aiProvider]);

  async function refreshPacks() {
    const list = await window.studio.listModelPacks();
    setPacks(list);
    setSelectedModel(previous => {
      if (previous && list.some(pack => pack.id === previous)) return previous;
      return list[0]?.id ?? '';
    });
  }

  useEffect(() => {
    void refreshPacks();
    const offAnalysis = window.studio.onShortsProgress((nextStage, nextPercent) => {
      if (phaseRef.current !== 'analyze') return;
      setStage(nextStage);
      setPercent(16 + Math.round((nextPercent / 100) * 20));
    });
    const offAssistant = window.studio.onAssistantProgress((nextStage, nextPercent) => {
      if (phaseRef.current !== 'metadata') return;
      setStage(nextStage);
      setPercent(36 + Math.round((nextPercent / 100) * 16));
    });
    const offThumbnails = window.studio.onThumbnailCandidatesProgress((nextStage, nextPercent) => {
      if (phaseRef.current !== 'thumbnails') return;
      setStage(nextStage);
      setPercent(52 + Math.round((nextPercent / 100) * 20));
    });
    const offRender = window.studio.onShortRenderProgress(payload => {
      if (phaseRef.current !== 'render') return;
      const { index, count } = renderRef.current;
      const within = Math.max(0, Math.min(100, payload.percent)) / 100;
      setPercent(78 + Math.round(((index + within) / Math.max(1, count)) * 22));
    });
    return () => {
      offAnalysis();
      offAssistant();
      offThumbnails();
      offRender();
    };
  }, []);

  async function saveSettings(patch: SettingsPatch): Promise<AppSettings> {
    const next = await window.studio.setSettings(patch);
    onSettings(next);
    return next;
  }

  function applyCustomSettings(next: AppSettings) {
    setCustomNameDraft(next.customApiName || 'Other API');
    setCustomEndpointDraft(next.customApiEndpoint || '');
    setCustomModelDraft(next.customApiModel || '');
    setCustomAuthDraft(next.customApiAuthHeader || 'bearer');
  }

  async function saveGoogleKey() {
    const key = apiKeyDraft.trim();
    if (!key) return;
    setError('');
    try {
      await saveSettings({ googleApiKey: key });
      setApiKeyDraft('');
      onNotify('Google API key saved and hidden on this PC.');
    } catch (cause: any) {
      setError(cause?.message || String(cause));
    }
  }

  async function saveCustomProvider() {
    const key = apiKeyDraft.trim();
    const name = customNameDraft.trim() || 'Other API';
    const endpoint = customEndpointDraft.trim();
    const model = customModelDraft.trim();
    if (!key && !hasCustomKey && !endpoint && !model) return;
    setError('');
    try {
      const patch: SettingsPatch = {
        customApiName: name,
        customApiEndpoint: endpoint,
        customApiModel: model,
        customApiAuthHeader: customAuthDraft
      };
      if (key) patch.customApiKey = key;
      const next = await saveSettings(patch);
      setApiKeyDraft('');
      applyCustomSettings(next);
      onNotify(key ? 'API key saved and hidden on this PC.' : 'Provider settings saved.');
    } catch (cause: any) {
      setError(cause?.message || String(cause));
    }
  }

  async function importModel() {
    if (importing || busy) return;
    setImporting(true);
    setError('');
    try {
      const imported = await window.studio.importModelPack('file');
      if (imported) {
        await refreshPacks();
        setSelectedModel(imported.id);
        onNotify(`Imported ${imported.name}`);
      }
    } catch (cause: any) {
      setError(cause?.message || String(cause));
    } finally {
      setImporting(false);
    }
  }

  function ensureActive(initialVideoPath: string) {
    if (cancelledRef.current) throw new Error('__cancelled__');
    if (videoRef.current.path !== initialVideoPath) {
      throw new Error('The video changed, so the AI run stopped.');
    }
  }

  async function ensureCues(current: SubtitleCue[], initialVideoPath: string): Promise<SubtitleCue[]> {
    if (current.length) return current;
    phaseRef.current = 'captions';
    setStage('Generating offline captions…');
    setPercent(4);
    const generated = await window.studio.generateSubtitles(video.path);
    ensureActive(initialVideoPath);
    if (!generated.length) {
      throw new Error('No speech was detected, so there is nothing to analyse. Import an SRT/VTT file instead.');
    }
    onCaptions(generated);
    return generated;
  }

  async function generateEverything() {
    if (busy) return;
    if (!aiEnabled) {
      setError('Turn AI on first. You can switch it off any time.');
      return;
    }
    if (!outputDir) {
      setError('Choose an output folder in the Export card first.');
      return;
    }
    if (!cloudReady) {
      setError(aiProvider === 'custom'
        ? 'Add your provider endpoint, model and API key, then try again.'
        : 'Add your Google AI API key, then try again.');
      return;
    }
    const initialVideoPath = video.path;
    cancelledRef.current = false;
    setBusy(true);
    setError('');
    setRendered(0);
    setPercent(2);
    setStage('Starting the local AI run…');
    let workingCues = cues;
    let workingAssistant = assistant;
    let workingShorts = shorts;
    let metadataSkipped = false;
    let metadataFailed = false;
    let captionsSkipped = false;
    let shortsRendered = 0;
    let thumbnailDone = false;
    let thumbnailFailed = false;

    try {
      if (!workingCues.length) {
        if (!video.hasAudio) {
          captionsSkipped = true;
        } else {
          try {
            workingCues = await ensureCues(workingCues, initialVideoPath);
          } catch (cause: any) {
            if (cancelledRef.current) throw new Error('__cancelled__');
            if (videoRef.current.path !== initialVideoPath) throw cause;
            captionsSkipped = true;
            workingCues = [];
          }
        }
      }

      phaseRef.current = 'analyze';
      setStage('Scoring the transcript and planning crops…');
      setPercent(17);
      const analysis = await window.studio.analyzeShorts(video.path, workingCues, shorts.settings, keeps);
      ensureActive(initialVideoPath);
      if (!analysis.candidates.length) {
        throw new Error('No strong moments were found. Try a longer target duration in Auto-Shorts.');
      }
      workingShorts = shortsStateFromAnalysis(analysis, shorts.settings);
      onShorts(workingShorts);

      const canUseMetadata = aiProvider === 'local' ? Boolean(selectedModel) : cloudReady;
      if (canUseMetadata && workingCues.length) {
        phaseRef.current = 'metadata';
        setStage(aiProvider === 'google'
          ? 'Writing title, description and tags with Google AI…'
          : aiProvider === 'custom'
            ? `Writing title, description and tags with ${customNameDraft.trim() || 'your API provider'}…`
            : 'Writing the title, description and tags…');
        setPercent(37);
        try {
          const meta = await window.studio.generateAssistant(
            {
              videoPath: video.path,
              cues: workingCues,
              outputLanguage: language.trim() || 'English',
              titleCount: 5,
              includeChapters: true,
              tone
            },
            aiProvider === 'local' ? selectedModel : undefined
          );
          ensureActive(initialVideoPath);
          workingAssistant = meta;
          onAssistant(meta);
        } catch (cause: any) {
          if (cancelledRef.current) throw new Error('__cancelled__');
          if (videoRef.current.path !== initialVideoPath) throw cause;
          metadataFailed = true;
          metadataSkipped = true;
        }
      } else {
        metadataSkipped = true;
      }

      try {
        phaseRef.current = 'thumbnails';
        setStage('Finding the best thumbnail frames…');
        setPercent(53);
        const candidates = await window.studio.generateThumbnailCandidates(video.path, outputDir, AUTO_PACKAGE_THUMBNAILS);
        ensureActive(initialVideoPath);
        onThumbnailCandidates(candidates);

        if (candidates.length) {
          phaseRef.current = 'compose';
          setStage('Composing the 1280×720 thumbnail…');
          setPercent(73);
          const best = candidates[0];
          const text = overlayTextForThumbnail(workingAssistant, detectionText(analysis.candidates[0]?.title ?? '', video));
          const overlay: ThumbnailOverlay = { ...DEFAULT_THUMBNAIL_OVERLAY, ...thumbnailOverlay, enabled: Boolean(text), text };
          onThumbnailOverlay(overlay);
          const result = await window.studio.composeThumbnail({
            videoPath: video.path,
            frameTime: best.frameTime,
            crop: best.crop,
            overlay,
            outputDir
          });
          ensureActive(initialVideoPath);
          onThumbnail(result);
          thumbnailDone = true;
        }
      } catch (cause: any) {
        if (cancelledRef.current) throw new Error('__cancelled__');
        if (videoRef.current.path !== initialVideoPath) throw cause;
        thumbnailFailed = true;
      }

      if (renderShorts) {
        const targets = shortsToRender(workingShorts.candidates, shortCount);
        phaseRef.current = 'render';
        renderRef.current = { index: 0, count: Math.max(1, targets.length) };
        for (let index = 0; index < targets.length; index += 1) {
          ensureActive(initialVideoPath);
          renderRef.current = { index, count: Math.max(1, targets.length) };
          setStage(`Rendering short ${index + 1} of ${targets.length}…`);
          setPercent(78 + Math.round((index / Math.max(1, targets.length)) * 22));
          const candidate = targets[index];
          workingShorts = updateShortCandidate(workingShorts, candidate.id, { status: 'rendering', error: undefined, outputPath: undefined });
          onShorts(workingShorts);
          try {
            const output = await window.studio.renderShort({
              videoPath: video.path,
              candidate,
              settings: workingShorts.settings,
              cues: workingCues,
              outputDir,
              index: index + 1
            });
            workingShorts = updateShortCandidate(workingShorts, candidate.id, { status: 'done', outputPath: output, error: undefined });
            shortsRendered += 1;
            setRendered(shortsRendered);
          } catch (cause: any) {
            if (cancelledRef.current || /abort|cancel/i.test(String(cause?.message || cause))) {
              workingShorts = updateShortCandidate(workingShorts, candidate.id, { status: 'idle', error: undefined });
              onShorts(workingShorts);
              break;
            }
            workingShorts = updateShortCandidate(workingShorts, candidate.id, { status: 'error', error: cause?.message || String(cause) });
          }
          onShorts(workingShorts);
        }
      }

      if (cancelledRef.current) {
        setStage('Cancelled. Finished files were kept.');
        setPercent(100);
      } else {
        const notes: string[] = [];
        if (captionsSkipped) notes.push('no captions');
        if (thumbnailFailed) notes.push('thumbnail unavailable');
        if (metadataFailed) notes.push('packaging failed');
        else if (metadataSkipped) notes.push(aiProvider === 'local' ? 'no local model' : 'no API key');
        setPercent(100);
        setStage(
          `Done — ${shortsRendered} short${shortsRendered === 1 ? '' : 's'}` +
          `${thumbnailDone ? ', 1 thumbnail' : ''}` +
          `${metadataSkipped ? ', media only' : ', packaging ready'}` +
          `${notes.length ? ` (${notes.join(', ')})` : ''}.`
        );
        onNotify(`AI run finished: ${shortsRendered} short${shortsRendered === 1 ? '' : 's'}${thumbnailDone ? ' and a thumbnail' : ''}.`);
      }
    } catch (cause: any) {
      const message = cause?.message || String(cause);
      if (cancelledRef.current || message === '__cancelled__') {
        setStage('Cancelled. Finished files were kept.');
      } else {
        setStage('');
        setError(message);
      }
    } finally {
      phaseRef.current = 'idle';
      setBusy(false);
    }
  }

  async function cancel() {
    if (!busy) return;
    cancelledRef.current = true;
    setStage('Cancelling…');
    await Promise.allSettled([window.studio.cancelAssistant(), window.studio.cancelShortRender()]);
  }

  function markCopied(label: string) {
    setCopied(label);
    window.setTimeout(() => setCopied(previous => (previous === label ? '' : previous)), 1400);
  }

  const noModel = packs.length === 0;
  const title = assistant?.titles?.[0] ?? '';
  const shortReady = shorts.candidates.filter(candidate => candidate.status === 'done').length;
  const canGenerate = aiEnabled && Boolean(outputDir) && cloudReady;
  const customConfigDirty =
    customNameDraft.trim() !== (settings?.customApiName || 'Other API') ||
    customEndpointDraft.trim() !== (settings?.customApiEndpoint ?? '') ||
    customModelDraft.trim() !== (settings?.customApiModel ?? '') ||
    customAuthDraft !== (settings?.customApiAuthHeader ?? 'bearer');

  return (
    <section className="panel inspector-card ai-panel">
      <div className="panel-head compact">
        <div>
          <span className="eyebrow">One click · you control when AI runs</span>
          <h2>AI Panel</h2>
        </div>
        <label className="ai-toggle" title="Turn AI features on or off">
          <input
            type="checkbox"
            checked={aiEnabled}
            onChange={event => { void saveSettings({ aiEnabled: event.target.checked }); }}
            disabled={busy}
          />
          <span>{aiEnabled ? 'AI on' : 'AI off'}</span>
        </label>
      </div>

      <p className="ai-lede">
        Makes a vertical short, a 1280x720 thumbnail and the title, description and tags in one run.
        AI stays off until you switch it on, so you decide when any AI work may run.
      </p>

      <div className="ai-provider-row">
        <label>
          <span>AI provider</span>
          <select
            value={aiProvider}
            onChange={event => { void saveSettings({ aiProvider: event.target.value as 'google' | 'custom' | 'local' }); }}
            disabled={busy}
          >
            <option value="google">Google AI (free tier key)</option>
            <option value="custom">Other provider (OpenAI-compatible)</option>
            <option value="local">Local model (offline)</option>
          </select>
        </label>
      </div>

      {aiProvider === 'google' && (
        <div className="ai-key-block">
          <label>
            <span>Google AI API key</span>
            <div className="ai-key-row">
              <input
                type="password"
                value={apiKeyDraft}
                onChange={event => setApiKeyDraft(event.target.value)}
                placeholder={hasGoogleKey ? 'Saved. Paste a new key to replace it' : 'Paste your free Gemini API key'}
                disabled={busy}
                autoComplete="off"
                spellCheck={false}
              />
              <button
                className="btn tiny primary"
                type="button"
                disabled={busy || !apiKeyDraft.trim()}
                onClick={() => { void saveGoogleKey(); }}
              >
                Save
              </button>
              {hasGoogleKey && (
                <button
                  className="btn tiny ghost"
                  type="button"
                  disabled={busy}
                  onClick={() => { void saveSettings({ googleApiKey: '' }); }}
                >
                  Remove
                </button>
              )}
            </div>
          </label>
          {hasGoogleKey && <div className="ai-key-status"><Icon name="shield" size={13} /> Saved key is hidden. It is never shown again in the app.</div>}
          <div className="log card-hint">
            <a href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer">
              Get a free API key from Google AI Studio
            </a>
            . The key is encrypted on this PC. With AI on, only the transcript digest is sent to Google;
            video files are never uploaded. Saving a key does not turn AI on.
          </div>
        </div>
      )}

      {aiProvider === 'custom' && (
        <div className="ai-key-block">
          <div className="ai-key-meta">
            <label>
              <span>Provider name</span>
              <input value={customNameDraft} onChange={event => setCustomNameDraft(event.target.value)} placeholder="Other API" disabled={busy} maxLength={80} />
            </label>
            <label>
              <span>Auth header</span>
              <select value={customAuthDraft} onChange={event => setCustomAuthDraft(event.target.value as 'bearer' | 'x-api-key')} disabled={busy}>
                <option value="bearer">Authorization: Bearer</option>
                <option value="x-api-key">x-api-key</option>
              </select>
            </label>
            <label className="ai-key-wide">
              <span>Chat endpoint</span>
              <input value={customEndpointDraft} onChange={event => setCustomEndpointDraft(event.target.value)} placeholder="https://api.provider.com/v1/chat/completions" disabled={busy} maxLength={500} spellCheck={false} />
            </label>
            <label className="ai-key-wide">
              <span>Model</span>
              <input value={customModelDraft} onChange={event => setCustomModelDraft(event.target.value)} placeholder="model-name" disabled={busy} maxLength={140} spellCheck={false} />
            </label>
          </div>
          <label>
            <span>API key for this provider</span>
            <div className="ai-key-row">
              <input
                type="password"
                value={apiKeyDraft}
                onChange={event => setApiKeyDraft(event.target.value)}
                placeholder={hasCustomKey ? 'Saved. Paste a new key to replace it' : 'Paste the API key'}
                disabled={busy}
                autoComplete="off"
                spellCheck={false}
              />
              <button
                className="btn tiny primary"
                type="button"
                disabled={busy || (!apiKeyDraft.trim() && !customConfigDirty)}
                onClick={() => { void saveCustomProvider(); }}
              >
                Save
              </button>
              {hasCustomKey && (
                <button
                  className="btn tiny ghost"
                  type="button"
                  disabled={busy}
                  onClick={() => { void saveSettings({ customApiKey: '' }); }}
                >
                  Remove
                </button>
              )}
            </div>
          </label>
          {hasCustomKey && <div className="ai-key-status"><Icon name="shield" size={13} /> Saved key is hidden. It is never shown again in the app.</div>}
          <div className="log card-hint">
            Works with OpenAI-compatible chat-completions APIs. You can paste a full endpoint or just the
            base URL; <code>/v1/chat/completions</code> is added when needed. Only the transcript digest is
            sent, and the key is stored encrypted on this PC.
          </div>
        </div>
      )}

      {aiProvider === 'local' && (
        <>
          <div className="assistant-model-row">
            <select
              value={selectedModel}
              onChange={event => setSelectedModel(event.target.value)}
              disabled={busy || noModel || importing}
              title="Local GGUF model"
            >
              {noModel && <option value="">No model installed - media only</option>}
              {packs.map(pack => (<option key={pack.id} value={pack.id}>{pack.name}</option>))}
            </select>
            <button className="btn tiny" onClick={importModel} disabled={busy || importing}>
              {importing ? 'Importing...' : packs.length ? 'Import another .gguf...' : 'Import .gguf model...'}
            </button>
          </div>
          <div className="log card-hint">Local mode is fully offline. Import any GGUF model that fits your PC. Without a model, titles/description/tags are skipped.</div>
        </>
      )}

      {!aiEnabled && (
        <div className="log card-hint">
          AI is off. Turn it on when you want packaging; shorts, thumbnails and all other editing tools still work.
        </div>
      )}

      <div className="ai-options">
        <label>
          <span>Shorts</span>
          <input type="number" min={0} max={AUTO_PACKAGE_MAX_SHORTS} value={shortCount} onChange={event => setShortCount(clampShortCount(Number(event.target.value)))} disabled={busy || !renderShorts} />
        </label>
        <label>
          <span>Tone</span>
          <select value={tone} onChange={event => setTone(event.target.value as Tone)} disabled={busy}>
            {Object.entries(TONE_LABELS).map(([value, label]) => (<option key={value} value={value}>{label}</option>))}
          </select>
        </label>
        <label>
          <span>Language</span>
          <input value={language} onChange={event => setLanguage(event.target.value)} maxLength={40} disabled={busy} placeholder="English" />
        </label>
        <label className="assistant-check ai-render-check">
          <input type="checkbox" checked={renderShorts} onChange={event => setRenderShorts(event.target.checked)} disabled={busy} />
          <span>Render shorts</span>
        </label>
      </div>

      <div className="row card-actions">
        <button className="btn primary" onClick={generateEverything} disabled={busy || !canGenerate}>
          <Icon name="sparkles" size={15} />
          {busy ? 'Making everything…' : 'Generate shorts, thumbnail + packaging'}
        </button>
        {busy && <button className="btn ghost" onClick={cancel}>Cancel</button>}
      </div>

      {busy && (
        <>
          <div className="progress ai-progress"><span style={{ width: `${Math.max(2, percent)}%` }} /></div>
          <div className="log card-hint">{stage || 'Working…'}</div>
        </>
      )}
      {!busy && stage && <div className="log card-hint">{stage}</div>}
      {error && <div className="form-status is-error">{error}</div>}
      {!outputDir && <div className="log card-hint">Choose an output folder in the Export card to save the results.</div>}

      {(assistant || thumbnailCandidates.length > 0 || shortReady > 0) && (
        <div className="ai-result">
          <div className="ai-result-stats">
            <span><b>{shortReady}</b> short{shortReady === 1 ? '' : 's'}</span>
            <span><b>{thumbnailCandidates.length}</b> frames</span>
            <span><b>{assistant ? assistant.tags.length : 0}</b> tags</span>
          </div>

          {title && (
            <div className="ai-result-row">
              <div>
                <span className="ai-result-label">Best title</span>
                <p className="ai-result-title">{title}</p>
              </div>
              <div className="row">
                <button className="btn tiny" onClick={() => { void copyText(title); markCopied('title'); onNotify('Title copied'); }}>{copied === 'title' ? 'Copied' : 'Copy'}</button>
                <button className="btn tiny" onClick={() => onUseTitle(title)}>Use</button>
              </div>
            </div>
          )}

          {assistant?.description && (
            <div className="ai-result-row">
              <div className="ai-result-grow">
                <span className="ai-result-label">Description</span>
                <p className="ai-result-description">{assistant.description}</p>
              </div>
              <button className="btn tiny" onClick={() => { void copyText(assistant.description); markCopied('description'); onNotify('Description copied'); }}>{copied === 'description' ? 'Copied' : 'Copy'}</button>
            </div>
          )}

          {assistant && assistant.tags.length > 0 && (
            <div>
              <span className="ai-result-label">Tags</span>
              <div className="assistant-chips">{assistant.tags.slice(0, 12).map(tag => <span key={tag}>{tag}</span>)}</div>
            </div>
          )}

          {rendered > 0 && (
            <button className="btn tiny" onClick={() => window.studio.openPath(outputDir)}>
              <Icon name="folder-open" size={13} /> Open output folder
            </button>
          )}
        </div>
      )}
    </section>
  );
}

function detectionText(candidateTitle: string, video: VideoInfo): string {
  const clean = candidateTitle.replace(/\s+/g, ' ').trim();
  if (clean) return clean;
  return video.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim();
}
