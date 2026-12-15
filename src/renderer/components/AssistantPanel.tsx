import { useEffect, useRef, useState } from 'react';
import type {
  AssistantResult,
  ModelPackInfo,
  SubtitleCue,
  VideoInfo
} from '../../shared/types';
import { Icon } from './Icons';

interface AssistantPanelProps {
  video: VideoInfo | null;
  aiEnabled: boolean;
  cues: SubtitleCue[];
  value: AssistantResult | null;
  onChange: (next: AssistantResult | null) => void;
  onUseTitle: (title: string) => void;
  onNotify: (message: string) => void;
}

function copyText(text: string): Promise<void> {
  return navigator.clipboard.writeText(text);
}

export function AssistantPanel({ video, aiEnabled, cues, value, onChange, onUseTitle, onNotify }: AssistantPanelProps) {
  const [packs, setPacks] = useState<ModelPackInfo[]>([]);
  const [selectedModel, setSelectedModel] = useState('');
  const [language, setLanguage] = useState('English');
  const [tone, setTone] = useState<'clear' | 'energetic' | 'technical' | 'friendly'>('clear');
  const [includeChapters, setIncludeChapters] = useState(true);
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState('');
  const [percent, setPercent] = useState(0);
  const [preview, setPreview] = useState('');
  const [importing, setImporting] = useState(false);
  const [importStage, setImportStage] = useState('');
  const [error, setError] = useState('');
  const [editingDescription, setEditingDescription] = useState(false);
  const [descriptionDraft, setDescriptionDraft] = useState('');
  const cancelRef = useRef(false);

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
    const unsubscribeTokens = window.studio.onAssistantToken(token => {
      setPreview(previous => `${previous}${token}`.slice(-2600));
    });
    const unsubscribeProgress = window.studio.onAssistantProgress((nextStage, nextPercent) => {
      setStage(nextStage);
      setPercent(nextPercent);
    });
    const unsubscribeImport = window.studio.onModelImportProgress((nextStage, nextPercent) => {
      setImportStage(`${nextStage} (${Math.round(nextPercent)}%)`);
    });
    return () => {
      unsubscribeTokens();
      unsubscribeProgress();
      unsubscribeImport();
    };
  }, []);

  async function importPack(mode: 'file' | 'folder') {
    if (importing) return;
    setImporting(true);
    setError('');
    setImportStage(mode === 'folder' ? 'Choose a model pack folder…' : 'Choose a .gguf file…');
    try {
      const imported = await window.studio.importModelPack(mode);
      if (imported) {
        await refreshPacks();
        setSelectedModel(imported.id);
        onNotify(`Imported ${imported.name}`);
      }
    } catch (cause: any) {
      setError(cause?.message || String(cause));
    } finally {
      setImporting(false);
      setImportStage('');
    }
  }

  async function removeSelected() {
    if (!selectedModel) return;
    if (!window.confirm('Remove this model pack from this PC? The downloaded file is deleted.')) return;
    try {
      await window.studio.removeModelPack(selectedModel);
      await refreshPacks();
      onNotify('Model pack removed');
    } catch (cause: any) {
      setError(cause?.message || String(cause));
    }
  }

  async function generate() {
    if (busy) return;
    if (!aiEnabled) {
      setError('AI is turned off. Turn it on in the AI Panel first.');
      return;
    }
    if (!video) {
      setError('Open a video first.');
      return;
    }
    if (!selectedModel) {
      setError('Import a model pack first.');
      return;
    }
    cancelRef.current = false;
    setBusy(true);
    setError('');
    setPreview('');
    setPercent(2);
    setStage('Preparing the transcript digest…');
    try {
      const result = await window.studio.generateAssistant(
        {
          videoPath: video.path,
          cues,
          outputLanguage: language.trim() || 'English',
          titleCount: 5,
          includeChapters,
          tone
        },
        selectedModel
      );
      onChange(result);
      setPreview('');
      setStage('Ready');
      setPercent(100);
      onNotify('AI packaging generated');
    } catch (cause: any) {
      if (cancelRef.current || /abort|cancel/i.test(String(cause?.message || cause))) {
        setStage('Cancelled');
      } else {
        setError(cause?.message || String(cause));
        setStage('');
      }
    } finally {
      setBusy(false);
    }
  }

  async function cancel() {
    if (!busy) return;
    cancelRef.current = true;
    await window.studio.cancelAssistant();
  }

  function beginDescriptionEdit() {
    if (!value) return;
    setDescriptionDraft(value.description);
    setEditingDescription(true);
  }

  function commitDescription() {
    if (!value) return;
    const description = descriptionDraft.replace(/\r\n/g, '\n').trim();
    onChange({ ...value, description: description || value.description });
    setEditingDescription(false);
  }

  const activePack = packs.find(pack => pack.id === selectedModel);
  const noModel = packs.length === 0;
  const noCaptions = cues.length === 0;

  return (
    <section className="panel inspector-card assistant-panel">
      <div className="panel-head compact">
        <div>
          <span className="eyebrow">Offline local model</span>
          <h2>AI Assistant</h2>
        </div>
        <span className="source-chip">
          {!aiEnabled ? 'AI off' : value ? 'Generated' : noModel ? 'No model' : 'Ready'}
        </span>
      </div>

      <div className="assistant-model-row">
        <select
          value={selectedModel}
          onChange={event => setSelectedModel(event.target.value)}
          disabled={busy || noModel}
          title="Local GGUF model pack"
        >
          {noModel && <option value="">No model installed</option>}
          {packs.map(pack => (
            <option key={pack.id} value={pack.id}>{pack.name}</option>
          ))}
        </select>
        <button className="btn tiny" onClick={() => importPack('file')} disabled={busy || importing}>
          Import .gguf…
        </button>
        <button className="btn tiny" onClick={() => importPack('folder')} disabled={busy || importing}>
          Import folder…
        </button>
        {selectedModel && (
          <button className="btn tiny ghost" onClick={removeSelected} disabled={busy}>
            Remove
          </button>
        )}
      </div>

      {importStage && <div className="log card-hint">{importStage}</div>}
      {noModel && (
        <div className="log card-hint">
          The assistant runs fully offline. Download a Qwen3 GGUF pack from the Thumbnail Studio website,
          then import the <b>.gguf</b> file here. Nothing is uploaded.
        </div>
      )}
      {activePack && (
        <div className="log card-hint">
          {Math.round(activePack.sizeBytes / (1024 * 1024))} MB · {activePack.license} · local context {activePack.context.toLocaleString()} tokens
        </div>
      )}

      <div className="assistant-options">
        <label>
          <span>Language</span>
          <input
            value={language}
            onChange={event => setLanguage(event.target.value)}
            maxLength={40}
            disabled={busy}
            placeholder="English"
          />
        </label>
        <label>
          <span>Tone</span>
          <select value={tone} onChange={event => setTone(event.target.value as typeof tone)} disabled={busy}>
            <option value="clear">Clear</option>
            <option value="energetic">Energetic</option>
            <option value="technical">Technical</option>
            <option value="friendly">Friendly</option>
          </select>
        </label>
        <label className="assistant-check">
          <input
            type="checkbox"
            checked={includeChapters}
            onChange={event => setIncludeChapters(event.target.checked)}
            disabled={busy}
          />
          <span>Chapters</span>
        </label>
      </div>

      {!aiEnabled && (
        <div className="log card-hint">
          AI is off, so this card will not load or run a model. Turn AI on in the AI Panel when you want packaging.
        </div>
      )}
      {noCaptions && (
        <div className="log card-hint">
          No captions are loaded. Generate captions first so the model has a transcript to work from.
        </div>
      )}

      <div className="row card-actions">
        <button
          className="btn primary"
          onClick={generate}
          disabled={busy || !aiEnabled || noModel || noCaptions || !video}
        >
          <Icon name="sparkles" size={15} />
          {busy ? 'Writing…' : value ? 'Regenerate' : 'Generate packaging'}
        </button>
        {busy && <button className="btn ghost" onClick={cancel}>Cancel</button>}
      </div>

      {busy && (
        <>
          <div className="progress" style={{ marginTop: 10 }}>
            <span style={{ width: `${Math.max(2, percent)}%` }} />
          </div>
          <div className="log card-hint">{stage || 'Loading the local model (first run can take a minute)…'}</div>
          {preview && <pre className="assistant-preview">{preview}</pre>}
        </>
      )}
      {!busy && stage && <div className="log card-hint">{stage}</div>}
      {error && <div className="form-status is-error">{error}</div>}

      {value && (
        <div className="assistant-output">
          <div className="assistant-block">
            <div className="assistant-block-head">
              <b>Titles</b>
              <span className="panel-note">click to copy</span>
            </div>
            <ol className="assistant-titles">
              {value.titles.map((title, index) => (
                <li key={`${title}-${index}`}>
                  <button
                    onClick={() => { void copyText(title); onNotify('Title copied'); }}
                    title="Copy this title"
                  >
                    {title}
                  </button>
                  <button
                    className="btn tiny"
                    onClick={() => onUseTitle(title)}
                    title="Use as the project name"
                  >
                    Use
                  </button>
                </li>
              ))}
            </ol>
          </div>

          <div className="assistant-block">
            <div className="assistant-block-head">
              <b>Hook</b>
              <button className="btn tiny" onClick={() => { void copyText(value.hook); onNotify('Hook copied'); }}>Copy</button>
            </div>
            <p className="assistant-text">{value.hook}</p>
          </div>

          <div className="assistant-block">
            <div className="assistant-block-head">
              <b>Description</b>
              <div className="row">
                <button className="btn tiny" onClick={() => { void copyText(value.description); onNotify('Description copied'); }}>Copy</button>
                <button className="btn tiny" onClick={beginDescriptionEdit} disabled={editingDescription}>Edit</button>
              </div>
            </div>
            {editingDescription ? (
              <div className="assistant-edit">
                <textarea
                  value={descriptionDraft}
                  onChange={event => setDescriptionDraft(event.target.value)}
                  rows={10}
                />
                <div className="row">
                  <button className="btn tiny primary" onClick={commitDescription}>Save</button>
                  <button className="btn tiny ghost" onClick={() => setEditingDescription(false)}>Cancel</button>
                </div>
              </div>
            ) : (
              <p className="assistant-text is-pre">{value.description}</p>
            )}
          </div>

          <div className="assistant-block">
            <div className="assistant-block-head">
              <b>Tags</b>
              <button className="btn tiny" onClick={() => { void copyText(value.tags.join(', ')); onNotify('Tags copied'); }}>Copy</button>
            </div>
            <div className="assistant-chips">
              {value.tags.map(tag => <span key={tag}>{tag}</span>)}
            </div>
          </div>

          <div className="assistant-block">
            <div className="assistant-block-head">
              <b>Hashtags</b>
              <button className="btn tiny" onClick={() => { void copyText(value.hashtags.join(' ')); onNotify('Hashtags copied'); }}>Copy</button>
            </div>
            <div className="assistant-chips is-hashtags">
              {value.hashtags.map(tag => <span key={tag}>{tag}</span>)}
            </div>
          </div>

          {value.chapters.length > 0 && (
            <div className="assistant-block">
              <div className="assistant-block-head">
                <b>Chapters</b>
                <button
                  className="btn tiny"
                  onClick={() => {
                    const text = value.chapters
                      .map(chapter => `${formatTime(chapter.time)} ${chapter.title}`)
                      .join('\n');
                    void copyText(text);
                    onNotify('Chapters copied');
                  }}
                >
                  Copy
                </button>
              </div>
              <ul className="assistant-chapters">
                {value.chapters.map(chapter => (
                  <li key={`${chapter.time}-${chapter.title}`}>
                    <b>{formatTime(chapter.time)}</b>
                    <span>{chapter.title}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="log card-hint">
            Generated by {activePack?.name ?? value.modelId} at {new Date(value.generatedAt).toLocaleString()}.
            Edit any field, or regenerate; the previous result stays until a new one succeeds.
          </div>
        </div>
      )}
    </section>
  );
}

function formatTime(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = total % 60;
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, '0')}:${String(rest).padStart(2, '0')}`
    : `${minutes}:${String(rest).padStart(2, '0')}`;
}
