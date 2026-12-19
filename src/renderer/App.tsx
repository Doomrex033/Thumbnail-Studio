import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import type {
  AppInfo,
  AppSettings,
  AssistantResult,
  AudioClip,
  AudioLayer,
  CaptionStyle,
  CropRect,
  EditableProject,
  PreviewRangeOptions,
  ProjectFile,
  RenderOptions,
  ReportAttachment,
  ShortsState,
  SubtitleCue,
  SubtitleTiming,
  SubtitleTrack,
  ThumbnailCandidate,
  ThumbnailOverlay,
  ThumbnailResult,
  TimelineMark,
  TrimRegion,
  UpdateInfo,
  UpdateProgress,
  VideoInfo
} from '../shared/types';
import { keepSegments, totalKept } from '../shared/timeline';
import { extensionDuration, mediaEnd, sourceTimeForPlayback } from '../shared/audio';
import {
  createProjectFile,
  DEFAULT_RENDER_OPTIONS,
  DEFAULT_SHORTS_SETTINGS,
  DEFAULT_THUMBNAIL_OVERLAY,
  fileStem,
  normalizeEditableProject,
  projectNameFromPath,
  projectSnapshot
} from '../shared/project';
import {
  detectSubtitleLanguage,
  mapCuesToOutput,
  normalizeCues,
  parseSubtitleText,
  subtitleLanguageLabel,
  TRANSLATABLE_LANGUAGES,
  translationLanguageCode
} from '../shared/subtitles';
import { PreviewPlayer, type PreviewPlayerHandle } from './components/PreviewPlayer';
import { ShortsPanel } from './components/ShortsPanel';
import { AssistantPanel } from './components/AssistantPanel';
import { ThumbnailAiPanel } from './components/ThumbnailAiPanel';
import { AIPanel } from './components/AIPanel';
import { Icon, type IconName } from './components/Icons';
import { Modal } from './components/Modal';

const EMPTY_CUES: SubtitleCue[] = [];
const DEVELOPER_EMAIL = 'het54595@gmail.com';
const DEVELOPER_NAME = 'Het Patel';
const REPORT_ATTACHMENT_LIMIT = 50 * 1024 * 1024;

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

let subtitleTrackCounter = 0;
function nextSubtitleTrackId(): string {
  subtitleTrackCounter += 1;
  return `subtitle-track-${Date.now()}-${subtitleTrackCounter}`;
}

const defaultRender: RenderOptions = { ...DEFAULT_RENDER_OPTIONS };

function emptyShortsState(): ShortsState {
  return { settings: { ...DEFAULT_SHORTS_SETTINGS }, candidates: [] };
}

type MenuName = '' | 'file' | 'help';
type PendingIntent =
  | { kind: 'new' }
  | { kind: 'open-project' }
  | { kind: 'close' }
  | { kind: 'open-video'; path: string };

function fmt(seconds: number): string {
  if (!Number.isFinite(seconds)) return '--';
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

function fmtPrecise(seconds: number): string {
  if (!Number.isFinite(seconds)) return '--';
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${s.toFixed(1).padStart(4, '0')}`;
}

function clampNumber(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

function MenuItem({
  icon,
  label,
  hint,
  onClick,
  danger = false,
  disabled = false
}: {
  icon: IconName;
  label: string;
  hint?: string;
  onClick: () => void;
  danger?: boolean;
  disabled?: boolean;
}) {
  return (
    <button
      className={`menu-item${danger ? ' is-danger' : ''}`}
      role="menuitem"
      onClick={onClick}
      disabled={disabled}
    >
      <span className="menu-item-icon"><Icon name={icon} size={16} /></span>
      <span className="menu-item-label">{label}</span>
      {hint && <span className="menu-item-hint">{hint}</span>}
    </button>
  );
}

export function App() {
  const [video, setVideo] = useState<VideoInfo | null>(null);
  const [thumbnail, setThumbnail] = useState<ThumbnailResult | null>(null);
  const [thumbUrl, setThumbUrl] = useState('');
  const [thumbnailBusy, setThumbnailBusy] = useState('');
  const [regions, setRegions] = useState<TrimRegion[]>([]);
  const [detectedRegions, setDetectedRegions] = useState<TrimRegion[]>([]);
  const [excluded, setExcluded] = useState<Set<number>>(new Set());
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [renderOpts, setRenderOpts] = useState<RenderOptions>(defaultRender);
  const [progress, setProgress] = useState(0);
  const [busy, setBusy] = useState('');
  const [output, setOutput] = useState('');
  const [log, setLog] = useState('');
  const [marks, setMarks] = useState<TimelineMark[]>([]);
  const [clipIn, setClipIn] = useState(0);
  const [clipOut, setClipOut] = useState(0);
  const [layers, setLayers] = useState<AudioLayer[]>([]);
  const [subtitleTracks, setSubtitleTracks] = useState<SubtitleTrack[]>([]);
  const [activeSubtitleTrackId, setActiveSubtitleTrackId] = useState('');
  const [captionTargetLanguage, setCaptionTargetLanguage] = useState('original');
  const [captionStyle, setCaptionStyle] = useState<CaptionStyle>('segments');
  const [captionTranslations, setCaptionTranslations] = useState<Record<string, SubtitleCue[]>>({});
  const [translationBusy, setTranslationBusy] = useState(false);
  const [subtitleStatus, setSubtitleStatus] = useState('');
  const [subtitleBusy, setSubtitleBusy] = useState(false);
  const [shorts, setShorts] = useState<ShortsState>(emptyShortsState);
  const [shortCrop, setShortCrop] = useState<CropRect | null>(null);
  const [assistant, setAssistant] = useState<AssistantResult | null>(null);
  const [thumbnailCandidates, setThumbnailCandidates] = useState<ThumbnailCandidate[]>([]);
  const [thumbnailOverlay, setThumbnailOverlay] = useState<ThumbnailOverlay>({ ...DEFAULT_THUMBNAIL_OVERLAY });
  const [rendering, setRendering] = useState(false);
  const [showResult, setShowResult] = useState(false);
  const [projectPath, setProjectPath] = useState('');
  const [projectName, setProjectName] = useState('Untitled project');
  const [savedSnapshot, setSavedSnapshot] = useState('');
  const [saving, setSaving] = useState(false);
  const [menuOpen, setMenuOpen] = useState<MenuName>('');
  const [pendingIntent, setPendingIntent] = useState<PendingIntent | null>(null);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [contactOpen, setContactOpen] = useState(false);
  const [updatesOpen, setUpdatesOpen] = useState(false);
  const [updateNotice, setUpdateNotice] = useState(false);
  const [updateBusy, setUpdateBusy] = useState(false);
  const [downloadingUpdate, setDownloadingUpdate] = useState(false);
  const [updateReady, setUpdateReady] = useState(false);
  const [updateProgress, setUpdateProgress] = useState<UpdateProgress | null>(null);
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null);
  const [updateError, setUpdateError] = useState('');
  const [contactText, setContactText] = useState('');
  const [contactStatus, setContactStatus] = useState('');
  const [contactAttachment, setContactAttachment] = useState<ReportAttachment | null>(null);
  const [attachmentBusy, setAttachmentBusy] = useState(false);
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null);
  const [toast, setToast] = useState('');
  const playerRef = useRef<PreviewPlayerHandle>(null);
  const captionJobRef = useRef(0);
  const translationJobRef = useRef(0);
  const toastTimer = useRef<number | null>(null);
  const dirtyRef = useRef(false);
  const actionsRef = useRef<{
    newProject: () => void;
    openProject: () => void;
    saveProject: (saveAs?: boolean) => Promise<boolean>;
    openVideo: () => void;
    closeEditor: () => void;
    checkUpdates: () => void;
  } | null>(null);

  const activeSubtitleTrack = useMemo(
    () => subtitleTracks.find(track => track.id === activeSubtitleTrackId) ?? subtitleTracks[0] ?? null,
    [subtitleTracks, activeSubtitleTrackId]
  );
  const subtitleCues = activeSubtitleTrack?.cues ?? EMPTY_CUES;
  const subtitleTiming = activeSubtitleTrack?.timing ?? 'source';
  const subtitleLabel = activeSubtitleTrack?.name ?? '';
  const subtitleLanguage = activeSubtitleTrack?.language ?? 'und';
  const sourceLanguage = subtitleLanguage === 'und' ? 'en' : subtitleLanguage;
  const translationKey = activeSubtitleTrack && captionTargetLanguage !== 'original'
    ? `${activeSubtitleTrack.id}:${captionTargetLanguage}`
    : '';
  const translatedCues = translationKey ? captionTranslations[translationKey] : undefined;
  const displayCues = translatedCues ?? subtitleCues;
  const displayLanguage = translatedCues ? captionTargetLanguage : subtitleLanguage;
  const translationPending =
    captionTargetLanguage !== 'original' &&
    captionTargetLanguage !== sourceLanguage &&
    !translatedCues;
  const translationReady =
    captionTargetLanguage === 'original' ||
    captionTargetLanguage === sourceLanguage ||
    !!translatedCues;

  const currentProject = useMemo<EditableProject>(() => normalizeEditableProject({
    videoPath: video?.path ?? '',
    renderOpts,
    regions,
    detectedRegions,
    excluded: [...excluded],
    clipIn,
    clipOut,
    marks,
    layers,
    subtitleTracks,
    activeSubtitleTrackId: activeSubtitleTrack?.id ?? activeSubtitleTrackId,
    captionTargetLanguage,
    captionStyle,
    thumbnail: thumbnail ? { ...thumbnail } : null,
    assistant,
    shorts,
    thumbnailCandidates,
    thumbnailOverlay
  }, video?.duration ?? 0), [
    video?.path,
    video?.duration,
    renderOpts,
    regions,
    detectedRegions,
    excluded,
    clipIn,
    clipOut,
    marks,
    layers,
    subtitleTracks,
    activeSubtitleTrack?.id,
    activeSubtitleTrackId,
    captionTargetLanguage,
    captionStyle,
    thumbnail,
    assistant,
    shorts,
    thumbnailCandidates,
    thumbnailOverlay
  ]);
  const currentSnapshot = useMemo(() => projectSnapshot(currentProject), [currentProject]);
  const dirty = Boolean(video) && currentSnapshot !== savedSnapshot;

  useEffect(() => { dirtyRef.current = dirty; }, [dirty]);

  useEffect(() => {
    let disposed = false;
    Promise.all([window.studio.getSettings(), window.studio.getAppInfo()]).then(([s, info]) => {
      if (disposed) return;
      setSettings(s);
      setAppInfo(info);
      setRenderOpts(o => ({ ...o, outputDir: s.outputDir }));
    });
    const unsubscribeRender = window.studio.onRenderProgress(setProgress);
    const unsubscribeSubtitles = window.studio.onSubtitleProgress(setSubtitleStatus);
    const unsubscribeTranslation = window.studio.onSubtitleTranslateProgress(setSubtitleStatus);
    const unsubscribeClose = window.studio.onCloseRequested(() => {
      if (dirtyRef.current) setPendingIntent({ kind: 'close' });
      else void window.studio.confirmClose();
    });
    const unsubscribeUpdateProgress = window.studio.onUpdateProgress(setUpdateProgress);
    const unsubscribeUpdateAvailable = window.studio.onUpdateAvailable(info => {
      setUpdateInfo(info);
      if (!info.upToDate) setUpdateNotice(true);
    });
    return () => {
      disposed = true;
      unsubscribeRender();
      unsubscribeSubtitles();
      unsubscribeTranslation();
      unsubscribeClose();
      unsubscribeUpdateProgress();
      unsubscribeUpdateAvailable();
    };
  }, []);

  useEffect(() => {
    const label = video ? projectName : 'Welcome';
    const title = `${dirty ? '● ' : ''}${label} — Thumbnail Studio`;
    document.title = title;
    void window.studio.setWindowTitle(title);
  }, [dirty, video, projectName]);

  useEffect(() => () => {
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
  }, []);

  const edgeRegions = useMemo<TrimRegion[]>(() => {
    if (!video) return [];
    const result: TrimRegion[] = [];
    if (clipIn > 0.05) {
      result.push({ start: 0, end: clipIn, type: 'manual', reason: 'Clip trimmed at start' });
    }
    if (video.duration - clipOut > 0.05) {
      result.push({ start: clipOut, end: video.duration, type: 'manual', reason: 'Clip trimmed at end' });
    }
    return result;
  }, [clipIn, clipOut, video]);

  const sortedMarks = useMemo(
    () => [...marks].sort((a, b) => a.time - b.time),
    [marks]
  );

  const markPairs = useMemo(() => {
    const pairs: Array<{ start: number; end: number; firstId: string; secondId: string }> = [];
    for (let index = 0; index + 1 < sortedMarks.length; index += 2) {
      const start = Math.min(sortedMarks[index].time, sortedMarks[index + 1].time);
      const end = Math.max(sortedMarks[index].time, sortedMarks[index + 1].time);
      if (end - start >= 0.05) {
        pairs.push({
          start,
          end,
          firstId: sortedMarks[index].id,
          secondId: sortedMarks[index + 1].id
        });
      }
    }
    return pairs;
  }, [sortedMarks]);

  const pendingMark = sortedMarks.length % 2 === 1 ? sortedMarks[sortedMarks.length - 1] : null;

  const markRegions = useMemo<TrimRegion[]>(
    () => markPairs.map(pair => ({
      start: pair.start,
      end: pair.end,
      type: 'manual',
      reason: 'Marked section'
    })),
    [markPairs]
  );

  const activeRegions = useMemo(
    () => [
      ...regions.filter((_, index) => !excluded.has(index)),
      ...edgeRegions,
      ...markRegions
    ],
    [regions, excluded, edgeRegions, markRegions]
  );

  const removedSeconds = useMemo(
    () => activeRegions.reduce((sum, r) => sum + Math.max(0, r.end - r.start), 0),
    [activeRegions]
  );

  const keeps = useMemo(
    () => (video ? keepSegments(activeRegions, video.duration) : []),
    [activeRegions, video]
  );

  const baseEnd = keeps.length ? keeps[keeps.length - 1][1] : 0;
  const outputDuration = useMemo(
    () => (video ? totalKept(keeps) + extensionDuration(layers, baseEnd) : 0),
    [video, keeps, layers, baseEnd]
  );

  // Imported/generated captions stay timed to the source video, so they are
  // remapped whenever a cut, mark or clip edge changes. Already-edited files
  // can be switched to output timing instead.
  const mappedCues = useMemo(() => {
    if (!displayCues.length) return [];
    if (subtitleTiming === 'output') return normalizeCues(displayCues, outputDuration);
    return mapCuesToOutput(displayCues, keeps);
  }, [displayCues, subtitleTiming, keeps, outputDuration]);

  const orderedRegions = useMemo(
    () => regions.map((region, index) => ({ region, index })).sort((a, b) => a.region.start - b.region.start),
    [regions]
  );

  const removedParts = useMemo(
    () => orderedRegions.filter(({ index }) => !excluded.has(index)),
    [orderedRegions, excluded]
  );

  const trimmedEdgeCount = edgeRegions.length;
  const totalRemovedParts = removedParts.length + trimmedEdgeCount + markPairs.length;
  const totalLayerClips = useMemo(
    () => layers.reduce((sum, layer) => sum + layer.clips.length, 0),
    [layers]
  );

  const markHint = useMemo(() => {
    if (!marks.length) {
      return 'Move the white playhead, then click + Add mark. Add a second mark to finish that cut.';
    }
    if (pendingMark) {
      return `Mark at ${fmtPrecise(pendingMark.time)}. Move the playhead and click + Add mark again to finish this cut.`;
    }
    return `${markPairs.length} marked range${markPairs.length === 1 ? '' : 's'}. Click Remove on a range to delete its marks and restore that footage.`;
  }, [marks.length, pendingMark, markPairs.length]);

  function showToast(message: string) {
    setToast(message);
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(''), 3600);
  }

  /** Clear the editing session without touching the saved project or settings. */
  function resetEditingState() {
    setVideo(null);
    setThumbnail(null);
    setThumbUrl('');
    setThumbnailBusy('');
    setRegions([]);
    setDetectedRegions([]);
    setExcluded(new Set());
    setMarks([]);
    setClipIn(0);
    setClipOut(0);
    setLayers([]);
    setSubtitleTracks([]);
    setActiveSubtitleTrackId('');
    setCaptionTargetLanguage('original');
    setCaptionStyle('segments');
    setCaptionTranslations({});
    setSubtitleStatus('');
    setSubtitleBusy(false);
    setTranslationBusy(false);
    setShorts(emptyShortsState());
    setAssistant(null);
    setThumbnailCandidates([]);
    setThumbnailOverlay({ ...DEFAULT_THUMBNAIL_OVERLAY });
    setOutput('');
    setProgress(0);
    setShowResult(false);
    setRenderOpts(previous => ({
      ...defaultRender,
      outputDir: previous.outputDir || settings?.outputDir || ''
    }));
    captionJobRef.current += 1;
    translationJobRef.current += 1;
  }

  async function loadVideo(filePath: string) {
    if (busy) return;
    try {
      resetEditingState();
      setProjectPath('');
      setProjectName(fileStem(filePath) || 'Untitled project');
      setSavedSnapshot('');
      setBusy('Reading video…');
      setLog('');

      const info = await window.studio.probe(filePath);
      setVideo(info);
      setClipIn(0);
      setClipOut(info.duration);

      setBusy('Selecting the best thumbnail…');
      const result = await window.studio.generateThumbnail(filePath, renderOpts.outputDir || settings?.outputDir);
      setThumbnail(result);
      setThumbUrl(await window.studio.readDataUrl(result.path));

      setBusy('Finding dead air and repeated parts…');
      const detected = await window.studio.detectTrim(filePath);
      setRegions(detected);
      setDetectedRegions(detected);

      const saved = detected.reduce((sum, r) => sum + Math.max(0, r.end - r.start), 0);
      setLog(
        detected.length
          ? `Found ${detected.length} candidate cut${detected.length === 1 ? '' : 's'}, about ${fmt(saved)} of removable material.`
          : 'No dead air or repeated sections detected. You can still export as-is.'
      );
      showToast('Video loaded — the project has not been saved yet.');
    } catch (error: any) {
      setLog(`Error: ${error?.message || String(error)}`);
    } finally {
      setBusy('');
    }
  }

  async function openVideo() {
    if (busy) return;
    const filePath = await window.studio.openVideo();
    if (!filePath) return;
    if (dirtyRef.current) {
      setPendingIntent({ kind: 'open-video', path: filePath });
      return;
    }
    await loadVideo(filePath);
  }

  function resetProject() {
    resetEditingState();
    setProjectPath('');
    setProjectName('Untitled project');
    setSavedSnapshot('');
    setLog('New project started. Open a video or a saved project to begin.');
    showToast('New project');
  }

  async function saveProject(saveAs = false): Promise<boolean> {
    if (saving) return false;
    if (!video) {
      showToast('Open a video before saving the project.');
      return false;
    }
    setSaving(true);
    try {
      const file = createProjectFile(currentProject, projectName, appInfo?.version ?? '0.4.0');
      const result = await window.studio.saveProject(file, saveAs ? '' : projectPath);
      if (!result) return false;
      setProjectPath(result.path);
      setProjectName(result.name);
      setSavedSnapshot(currentSnapshot);
      setLog(`Project saved to ${result.path}`);
      showToast(`Saved “${result.name}”`);
      return true;
    } catch (error: any) {
      setLog(`Could not save the project: ${error?.message || String(error)}`);
      showToast('Could not save the project.');
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function applyProjectFile(file: ProjectFile, path: string) {
    setMenuOpen('');
    setBusy('Opening project…');
    setLog('');
    try {
      const info = file.videoPath ? await window.studio.probe(file.videoPath) : null;
      const editable = normalizeEditableProject(file, info?.duration ?? 0);
      const effectiveRenderOpts = {
        ...editable.renderOpts,
        outputDir: editable.renderOpts.outputDir || settings?.outputDir || ''
      };
      resetEditingState();
      setVideo(info);
      setRenderOpts(effectiveRenderOpts);
      setRegions(editable.regions);
      setDetectedRegions(editable.detectedRegions);
      setExcluded(new Set(editable.excluded));
      setClipIn(editable.clipIn);
      setClipOut(info ? editable.clipOut : 0);
      setMarks(editable.marks);
      setLayers(editable.layers);
      setSubtitleTracks(editable.subtitleTracks);
      setActiveSubtitleTrackId(editable.activeSubtitleTrackId);
      setCaptionTargetLanguage(editable.captionTargetLanguage);
      setCaptionStyle(editable.captionStyle);
      setCaptionTranslations({});
      setThumbnail(editable.thumbnail);
      setThumbUrl('');
      setShorts(editable.shorts);
      setAssistant(editable.assistant);
      setThumbnailCandidates(editable.thumbnailCandidates);
      setThumbnailOverlay(editable.thumbnailOverlay);
      let effectiveThumbnail = editable.thumbnail;
      if (editable.thumbnail?.path) {
        try {
          setThumbUrl(await window.studio.readDataUrl(editable.thumbnail.path));
        } catch {
          effectiveThumbnail = null;
          setThumbnail(null);
        }
      }
      const name = file.projectName || projectNameFromPath(path);
      setProjectName(name);
      setProjectPath(path);
      setSavedSnapshot(projectSnapshot({
        ...editable,
        renderOpts: effectiveRenderOpts,
        clipOut: info ? editable.clipOut : 0,
        thumbnail: effectiveThumbnail
      }));
      setLog(`Opened “${name}”. ${editable.subtitleTracks.length} caption track${editable.subtitleTracks.length === 1 ? '' : 's'}, ${editable.layers.length} extra layer${editable.layers.length === 1 ? '' : 's'}.`);
      showToast(`Project “${name}” opened`);
    } catch (error: any) {
      setLog(`Could not open that project: ${error?.message || String(error)}`);
      showToast('Could not open the project.');
    } finally {
      setBusy('');
    }
  }

  async function pickProjectFile() {
    setMenuOpen('');
    try {
      const result = await window.studio.openProject();
      if (!result) return;
      await applyProjectFile(result.project, result.path);
    } catch (error: any) {
      setLog(`Could not open that project: ${error?.message || String(error)}`);
      showToast('Could not open the project.');
    }
  }

  function requestNewProject() {
    setMenuOpen('');
    if (dirtyRef.current) setPendingIntent({ kind: 'new' });
    else resetProject();
  }

  function requestOpenProject() {
    setMenuOpen('');
    if (dirtyRef.current) setPendingIntent({ kind: 'open-project' });
    else void pickProjectFile();
  }

  function requestClose() {
    setMenuOpen('');
    if (dirtyRef.current) setPendingIntent({ kind: 'close' });
    else void window.studio.confirmClose();
  }

  async function runIntent(intent: PendingIntent) {
    setPendingIntent(null);
    if (intent.kind === 'new') resetProject();
    else if (intent.kind === 'open-project') await pickProjectFile();
    else if (intent.kind === 'open-video') await loadVideo(intent.path);
    else if (intent.kind === 'close') await window.studio.confirmClose();
  }

  async function saveThenRunIntent() {
    const intent = pendingIntent;
    if (!intent) return;
    const saved = await saveProject();
    if (saved) await runIntent(intent);
  }

  async function checkUpdates() {
    setMenuOpen('');
    setUpdatesOpen(true);
    setUpdateBusy(true);
    setUpdateError('');
    setUpdateReady(false);
    setUpdateProgress(null);
    try {
      const info = await window.studio.checkForUpdatesOnline();
      setUpdateInfo(info);
      setUpdateNotice(!info.upToDate);
    } catch (error: any) {
      setUpdateInfo(null);
      setUpdateError(error?.message || String(error));
    } finally {
      setUpdateBusy(false);
    }
  }

  async function downloadUpdate() {
    if (!updateInfo || downloadingUpdate) return;
    setDownloadingUpdate(true);
    setUpdateError('');
    setUpdateProgress({ stage: 'checking', percent: 0, detail: 'Preparing the official installer…' });
    try {
      await window.studio.downloadUpdate(updateInfo);
      setUpdateReady(true);
      showToast(`v${updateInfo.latestVersion} is downloaded and ready to install.`);
    } catch (error: any) {
      setUpdateError(error?.message || String(error));
      setUpdateProgress(null);
    } finally {
      setDownloadingUpdate(false);
    }
  }

  async function installUpdate() {
    if (!updateReady) return;
    setUpdateError('');
    setUpdateProgress({ stage: 'installing', percent: 100, detail: 'Installing the update…' });
    try {
      await window.studio.installUpdate();
    } catch (error: any) {
      setUpdateError(error?.message || String(error));
      setUpdateProgress(null);
    }
  }

  function buildReport(): string {
    return [
      `Thumbnail Studio ${appInfo?.version ?? '0.4.0'} problem report`,
      '',
      contactText.trim() || '(Describe the problem here.)',
      '',
      `Attachment: ${contactAttachment
        ? `${contactAttachment.name} (${contactAttachment.kind}, ${formatFileSize(contactAttachment.size)})`
        : 'none'}`,
      '',
      '--- Diagnostics ---',
      `App version: ${appInfo?.version ?? 'unknown'}`,
      `Platform: ${appInfo?.platform ?? 'unknown'} ${appInfo?.arch ?? ''}`.trim(),
      `Electron: ${appInfo?.electron ?? 'unknown'}`,
      `Project: ${video ? projectName : 'none'}`,
      `Project file: ${projectPath || 'not saved yet'}`,
      `Video: ${video?.path ?? 'none'}`,
      `Output folder: ${renderOpts.outputDir || 'default'}`,
      `Caption tracks: ${subtitleTracks.length}`,
      `Extra layers: ${layers.length}`
    ].join('\n');
  }

  async function chooseReportAttachment() {
    if (attachmentBusy) return;
    setAttachmentBusy(true);
    try {
      const attachment = await window.studio.pickReportAttachment();
      if (attachment) {
        setContactAttachment(attachment);
        setContactStatus('');
      }
    } catch (error: any) {
      setContactStatus(`Could not attach that file: ${error?.message || String(error)}`);
    } finally {
      setAttachmentBusy(false);
    }
  }

  async function dropReportAttachment(event: DragEvent) {
    event.preventDefault();
    const file = event.dataTransfer.files[0];
    if (!file) return;
    const filePath = window.studio.getPathForFile(file);
    if (!filePath) return;
    if (attachmentBusy) return;
    setAttachmentBusy(true);
    try {
      const attachment = await window.studio.getReportAttachment(filePath);
      setContactAttachment(attachment);
      setContactStatus('');
    } catch (error: any) {
      setContactStatus(`Could not attach that file: ${error?.message || String(error)}`);
    } finally {
      setAttachmentBusy(false);
    }
  }

  async function sendReport() {
    if (contactText.trim().length < 5) {
      setContactStatus('Please describe the problem first (a sentence or two is enough).');
      return;
    }
    if (attachmentBusy) {
      setContactStatus('Wait for the attachment to finish loading.');
      return;
    }
    const subject = `Thumbnail Studio report (v${appInfo?.version ?? '0.4.0'})`;
    const body = buildReport();
    try {
      if (contactAttachment) {
        setContactStatus('Preparing a ready-to-send email with your attachment…');
        const result = await window.studio.sendReport({
          subject,
          body,
          attachmentPath: contactAttachment.path
        });
        if (result.opened) {
          setContactStatus(
            `Your email app should now show a draft with “${contactAttachment.name}” attached. ` +
            `Review the message and press Send.`
          );
          showToast('Report draft with attachment opened');
        } else {
          await window.studio.openExternal(result.mailtoUrl);
          if (result.attachmentPath) await window.studio.showItem(result.attachmentPath);
          setContactStatus(
            `Your email app opened without the attachment. Add “${contactAttachment.name}” manually — ` +
            `a copy was saved to ${result.attachmentPath}.`
          );
          showToast('Attach the saved file to the email');
        }
        return;
      }
      const url = `mailto:${DEVELOPER_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
      await window.studio.openExternal(url);
      setContactStatus(`Your email app should open with the report addressed to ${DEVELOPER_EMAIL}.`);
      showToast('Opening your email app…');
    } catch (error: any) {
      setContactStatus(`Could not open the email app: ${error?.message || String(error)}`);
    }
  }

  async function copyReport() {
    try {
      await navigator.clipboard.writeText(buildReport());
      setContactStatus('The report and diagnostics were copied to the clipboard.');
      showToast('Report copied');
    } catch (error: any) {
      setContactStatus(`Could not copy the report: ${error?.message || String(error)}`);
    }
  }

  /** Let the user replace the automatic frame with an image of their own. */
  async function chooseThumbnail() {
    if (!video || thumbnailBusy) return;
    try {
      const imagePath = await window.studio.pickThumbnail();
      if (!imagePath) return;
      setThumbnailBusy('Saving thumbnail…');
      const result = await window.studio.useManualThumbnail(
        video.path,
        imagePath,
        renderOpts.outputDir || settings?.outputDir
      );
      setThumbnail(result);
      setThumbUrl(await window.studio.readDataUrl(result.path));
      setLog(`Using your chosen thumbnail image: ${result.path}`);
    } catch (error: any) {
      setLog(`Could not use that thumbnail: ${error?.message || String(error)}`);
    } finally {
      setThumbnailBusy('');
    }
  }

  /** Re-run the automatic picker after a manual image was chosen. */
  async function chooseAutoThumbnail() {
    if (!video || thumbnailBusy) return;
    try {
      setThumbnailBusy('Selecting the best thumbnail…');
      const result = await window.studio.generateThumbnail(
        video.path,
        renderOpts.outputDir || settings?.outputDir
      );
      setThumbnail(result);
      setThumbUrl(await window.studio.readDataUrl(result.path));
      setLog(`Auto-selected thumbnail: ${result.path}`);
    } catch (error: any) {
      setLog(`Could not select a thumbnail: ${error?.message || String(error)}`);
    } finally {
      setThumbnailBusy('');
    }
  }

  async function onDrop(event: DragEvent) {
    event.preventDefault();
    const file = event.dataTransfer.files[0];
    if (!file) return;
    const filePath = window.studio.getPathForFile(file);
    if (!filePath) return;
    if (dirtyRef.current) {
      setPendingIntent({ kind: 'open-video', path: filePath });
      return;
    }
    await loadVideo(filePath);
  }

  async function pickOutput() {
    const dir = await window.studio.pickOutputDir();
    if (!dir) return;
    setRenderOpts(o => ({ ...o, outputDir: dir }));
    const next = await window.studio.setSettings({ outputDir: dir });
    setSettings(next);
  }

  async function render() {
    if (!video) return;
    if (captionTargetLanguage !== 'original' && !translationReady) {
      setLog('Captions are still translating. Wait for translation to finish, or switch Caption language back to Original, before rendering.');
      showToast('Wait for caption translation to finish.');
      return;
    }
    if (translationBusy || translationPending) {
      setLog('Wait for the caption translation to finish before exporting, or choose “Original” captions.');
      return;
    }
    try {
      setBusy('Rendering…');
      setProgress(0);
      setOutput('');
      setShowResult(false);
      setRendering(true);
      // Show the full edited timeline (cuts, layers and captions) while the
      // export runs, restarting it until ffmpeg finishes.
      playerRef.current?.seekTo(0);
      playerRef.current?.play();
      const result = await window.studio.render(
        video.path,
        activeRegions,
        layers,
        renderOpts,
        mappedCues
      );
      setOutput(result);
      setLog(`Done. Saved to ${result}`);
    } catch (error: any) {
      setLog(`Render failed: ${error?.message || String(error)}`);
    } finally {
      setBusy('');
      setRendering(false);
      setProgress(0);
    }
  }

  function previewCut(start: number, end: number, label: string, options: PreviewRangeOptions = {}) {
    if (!video) return;
    setShortCrop(options.short ? (options.crop ?? null) : null);
    playerRef.current?.playRange(start, end, label, options);
    setLog(options.short
      ? `Playing ${label} (${fmtPrecise(start)} → ${fmtPrecise(end)}) in a vertical 9:16 preview. The editor view returns to horizontal afterwards.`
      : `Playing ${label} (${fmtPrecise(start)} → ${fmtPrecise(end)}). The cut stays removed.`);
  }

  async function applyComposedThumbnail(result: ThumbnailResult) {
    setThumbnail(result);
    setThumbUrl(await window.studio.readDataUrl(result.path));
  }

  function applyAutoCaptionTrack(cues: SubtitleCue[]) {
    const track: SubtitleTrack = {
      id: nextSubtitleTrackId(),
      name: 'Auto-generated English',
      language: 'en',
      cues,
      timing: 'source',
      origin: 'auto'
    };
    // Regenerating replaces the previous auto track but keeps imported
    // language tracks so they can still be selected.
    setSubtitleTracks(prev => [...prev.filter(existing => existing.origin !== 'auto'), track]);
    setActiveSubtitleTrackId(track.id);
    setCaptionTargetLanguage('original');
    setCaptionTranslations({});
    setSubtitleStatus('');
  }

  async function generateCaptions() {
    if (!video || subtitleBusy) return;
    const job = captionJobRef.current + 1;
    captionJobRef.current = job;
    setSubtitleBusy(true);
    setSubtitleStatus('Preparing offline captions…');
    try {
      const cues = await window.studio.generateSubtitles(video.path);
      if (captionJobRef.current !== job) return;
      applyAutoCaptionTrack(cues);
      setLog(
        `Generated ${cues.length} caption${cues.length === 1 ? '' : 's'} with the offline speech engine. ` +
        'They follow every cut automatically. Choose a caption language to translate them on this PC.'
      );
    } catch (error: any) {
      if (captionJobRef.current !== job) return;
      setSubtitleStatus('');
      setLog(`Could not generate captions: ${error?.message || String(error)}`);
    } finally {
      if (captionJobRef.current === job) setSubtitleBusy(false);
    }
  }

  async function importCaptions() {
    if (!video || subtitleBusy) return;
    try {
      const filePath = await window.studio.openSubtitle();
      if (!filePath) return;
      await applyCaptions(filePath);
    } catch (error: any) {
      setLog(`Could not import captions: ${error?.message || String(error)}`);
    }
  }

  async function applyCaptions(filePath: string) {
    const text = await window.studio.readSubtitle(filePath);
    const cues = parseSubtitleText(text);
    if (!cues.length) {
      throw new Error('No timed captions were found in that SRT or VTT file.');
    }
    const name = filePath.split(/[\\/]/).pop() || 'Imported captions';
    const language = detectSubtitleLanguage(name, cues.map(cue => cue.text).join(' '));
    // Source timing is the default: the file is timed to the original video and
    // is remapped through every cut. If none of the cues overlap a kept range
    // but they do fit the edited output, the file was almost certainly exported
    // from the edited timeline already, so show it as-is instead of showing
    // nothing in the preview.
    const sourceMapped = mapCuesToOutput(cues, keeps);
    const outputMapped = normalizeCues(cues, outputDuration);
    // Only treat a file as output-timed when it genuinely fits inside the
    // edited length. A source-timed file whose captions all happen to fall in
    // removed ranges must stay hidden instead of being shown at the wrong time.
    const fitsOutput = cues.every(cue => cue.start >= -0.05 && cue.end <= outputDuration + 0.1);
    const outputTimed = sourceMapped.length === 0 && fitsOutput && outputMapped.length > 0;
    const track: SubtitleTrack = {
      id: nextSubtitleTrackId(),
      name,
      language,
      cues,
      timing: outputTimed ? 'output' : 'source',
      origin: 'imported'
    };
    captionJobRef.current += 1;
    setSubtitleBusy(false);
    setSubtitleTracks(prev => {
      const duplicate = prev.find(
        existing => existing.origin === 'imported' && existing.name.toLowerCase() === name.toLowerCase()
      );
      return duplicate
        ? prev.map(existing => (existing.id === duplicate.id ? track : existing))
        : [...prev, track];
    });
    setActiveSubtitleTrackId(track.id);
    setCaptionTargetLanguage('original');
    setCaptionTranslations({});
    setSubtitleStatus('');
    setLog(
      `Imported ${cues.length} ${subtitleLanguageLabel(language).toLowerCase()} caption${cues.length === 1 ? '' : 's'} from ${name}. ` +
      (outputTimed
        ? 'This file is timed to the edited output, so it is shown as-is.'
        : 'They are timed to the original video and auto-sync to the edited cut.') +
      ' Choose a caption language to translate them on this PC.'
    );

    // Jump to the first visible caption and play, so an import immediately
    // shows the captions moving over the preview like generated captions do.
    const firstCue = (outputTimed ? outputMapped : sourceMapped)[0];
    if (firstCue && keeps.length) {
      playerRef.current?.seekTo(sourceTimeForPlayback(keeps, firstCue.start));
      playerRef.current?.play();
    }
  }

  async function onSubtitleDrop(event: DragEvent) {
    event.preventDefault();
    event.stopPropagation();
    const file = event.dataTransfer.files[0];
    if (!file) return;
    const filePath = window.studio.getPathForFile(file);
    if (!filePath) return;
    if (!/\.(srt|vtt)$/i.test(filePath)) {
      setLog('Drop an SRT or VTT file here to add subtitles.');
      return;
    }
    try {
      await applyCaptions(filePath);
    } catch (error: any) {
      setLog(`Could not import captions: ${error?.message || String(error)}`);
    }
  }

  function updateSubtitleTiming(timing: SubtitleTiming) {
    if (!activeSubtitleTrack) return;
    setSubtitleTracks(prev => prev.map(track =>
      track.id === activeSubtitleTrack.id ? { ...track, timing } : track
    ));
  }

  /**
   * Translate a source track into the chosen language on demand and cache it,
   * so switching back and forth is instant. The video audio is never touched.
   */
  function ensureTranslation(track: SubtitleTrack, target: string) {
    if (target === 'original') return;
    const source = track.language === 'und' ? 'en' : track.language;
    if (target === source) return;

    const key = `${track.id}:${target}`;
    if (captionTranslations[key]) return;
    if (!translationLanguageCode(target)) {
      setCaptionTargetLanguage('original');
      setLog(`Machine translation is not available for ${subtitleLanguageLabel(target)}.`);
      return;
    }
    if (!translationLanguageCode(source)) {
      setCaptionTargetLanguage('original');
      setLog(
        `Machine translation cannot translate from ${subtitleLanguageLabel(source)}. ` +
        'Import captions in a supported language or use the original captions.'
      );
      return;
    }

    const job = translationJobRef.current + 1;
    translationJobRef.current = job;
    setTranslationBusy(true);
    setSubtitleStatus(`Preparing ${subtitleLanguageLabel(target)} captions…`);

    window.studio.translateSubtitles(track.cues, source, target)
      .then(translated => {
        if (translationJobRef.current !== job) return;
        setCaptionTranslations(prev => ({ ...prev, [key]: translated }));
        setSubtitleStatus(
          `${subtitleLanguageLabel(target)} captions are ready. The video audio was not changed.`
        );
      })
      .catch((error: any) => {
        if (translationJobRef.current !== job) return;
        setSubtitleStatus('');
        setLog(`Could not translate captions: ${error?.message || String(error)}`);
        setCaptionTargetLanguage('original');
      })
      .finally(() => {
        if (translationJobRef.current === job) setTranslationBusy(false);
      });
  }

  function changeCaptionLanguage(target: string) {
    setCaptionTargetLanguage(target);
    if (target !== 'original' && activeSubtitleTrack) {
      ensureTranslation(activeSubtitleTrack, target);
    }
  }

  function selectSubtitleTrack(id: string) {
    setActiveSubtitleTrackId(id);
    const track = subtitleTracks.find(existing => existing.id === id);
    if (track && captionTargetLanguage !== 'original') {
      ensureTranslation(track, captionTargetLanguage);
    }
  }

  /**
   * Save the captions that are currently shown as a standard SRT/VTT file.
   * The cues are already mapped onto the edited output, so the file lines up
   * with the exported video (cuts removed, translated text when selected).
   */
  async function exportSubtitleFile() {
    if (!video || !mappedCues.length) return;
    try {
      const language = translatedCues
        ? captionTargetLanguage
        : subtitleLanguage === 'und'
          ? 'en'
          : subtitleLanguage;
      const stem = video.name.replace(/\.[^.]+$/, '') || 'captions';
      const target = await window.studio.exportSubtitles(mappedCues, `${stem}.${language}.srt`);
      if (!target) return;
      setLog(
        `Exported ${mappedCues.length} caption${mappedCues.length === 1 ? '' : 's'} to ${target}. ` +
        'They are timed to the edited output, so they match the exported video.'
      );
    } catch (error: any) {
      setLog(`Could not export the subtitles: ${error?.message || String(error)}`);
    }
  }

  function clearCaptions() {
    captionJobRef.current += 1;
    translationJobRef.current += 1;
    setSubtitleBusy(false);
    setTranslationBusy(false);
    setSubtitleTracks([]);
    setActiveSubtitleTrackId('');
    setCaptionTargetLanguage('original');
    setCaptionTranslations({});
    setSubtitleStatus('');
    setLog('Subtitles cleared. The next export will not burn any captions.');
  }

  function toggle(index: number) {
    setExcluded(prev => {
      const next = new Set(prev);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  }

  function setAll(removeAll: boolean) {
    setExcluded(removeAll ? new Set() : new Set(regions.map((_, i) => i)));
    if (!removeAll && video) {
      setClipIn(0);
      setClipOut(video.duration);
      setMarks([]);
      setLog('All detected cuts are kept and every mark was cleared.');
    }
  }

  function updateRegion(index: number, patch: Partial<Pick<TrimRegion, 'start' | 'end'>>) {
    const duration = video?.duration ?? 0;
    if (duration <= 0) return;
    const minLength = 0.15;

    setRegions(prev => prev.map((region, i) => {
      if (i !== index) return region;
      const next = { ...region, ...patch };
      if (patch.start !== undefined) next.start = Math.min(next.start, next.end - minLength);
      if (patch.end !== undefined) next.end = Math.max(next.end, next.start + minLength);
      next.start = Math.max(0, Math.min(next.start, duration - minLength));
      next.end = Math.max(next.start + minLength, Math.min(next.end, duration));
      return next;
    }));
  }

  function resetRegions() {
    setRegions(detectedRegions.map(region => ({ ...region })));
    setExcluded(new Set());
    setMarks([]);
    setClipIn(0);
    setClipOut(video?.duration ?? 0);
  }

  function addMark() {
    if (!video) return;
    const time = clampNumber(playerRef.current?.getTime() ?? 0, 0, video.duration);
    if (marks.some(mark => Math.abs(mark.time - time) < 0.05)) {
      setLog('There is already a mark at this position. Move the playhead first.');
      return;
    }

    const next = [...marks, { id: makeId('mark'), time }];
    const sorted = [...next].sort((a, b) => a.time - b.time);
    setMarks(next);

    if (sorted.length % 2 === 0) {
      const first = sorted[sorted.length - 2];
      const second = sorted[sorted.length - 1];
      const start = Math.min(first.time, second.time);
      const end = Math.max(first.time, second.time);
      setLog(`Marked ${fmtPrecise(start)} → ${fmtPrecise(end)}. This part is removed from the preview and export.`);
    } else {
      setLog(`Mark added at ${fmtPrecise(time)}. Move the playhead and click + Add mark again to finish this cut.`);
    }
  }

  function removeMarkPair(firstId: string, secondId: string, start: number, end: number) {
    setMarks(prev => prev.filter(mark => mark.id !== firstId && mark.id !== secondId));
    setLog(`Removed the marks around ${fmtPrecise(start)} → ${fmtPrecise(end)}. That footage is restored.`);
  }

  function removePendingMark() {
    if (!pendingMark) return;
    setMarks(prev => prev.filter(mark => mark.id !== pendingMark.id));
    setLog(`Removed the single mark at ${fmtPrecise(pendingMark.time)}.`);
  }

  function clearMarks() {
    setMarks([]);
    setLog('All marks cleared. Every marked section was restored.');
  }

  function restoreRegion(index: number) {
    setExcluded(prev => {
      const next = new Set(prev);
      next.add(index);
      return next;
    });
  }

  function restoreAll() {
    setExcluded(new Set(regions.map((_, index) => index)));
    setMarks([]);
    if (video) {
      setClipIn(0);
      setClipOut(video.duration);
    }
  }

  function trimEdge(edge: 'start' | 'end', time: number) {
    if (!video) return;
    const minLength = 0.2;
    if (edge === 'start') {
      setClipIn(clampNumber(time, 0, Math.max(0, clipOut - minLength)));
    } else {
      setClipOut(clampNumber(time, Math.min(video.duration, clipIn + minLength), video.duration));
    }
  }

  function makeId(prefix: string): string {
    const random = typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : Math.random().toString(36).slice(2, 10);
    return `${prefix}-${random}`;
  }

  function addLayer() {
    setLayers(prev => [
      ...prev,
      {
        id: makeId('layer'),
        name: `Layer ${prev.length + 1}`,
        muted: false,
        volume: 1,
        clips: []
      }
    ]);
  }

  async function addClipFromPath(layerId: string, mediaPath: string) {
    if (!video) return;
    try {
      const info = await window.studio.probeMedia(mediaPath);
      const layer = layers.find(item => item.id === layerId);
      if (!layer) return;

      // Visual media (video or image) added to a layer continues after
      // everything already on the timeline, so it plays after the current
      // ending instead of covering the main video. Audio stays overlaid.
      const baseEnd = keeps.length ? keeps[keeps.length - 1][1] : video.duration;
      const timelineEnd = Math.max(baseEnd, mediaEnd(layers));
      const layerEnd = layer.clips.reduce((max, clip) => Math.max(max, clip.end), 0);

      let clipStart: number;
      let clipLength: number;
      if (info.kind === 'video' || info.kind === 'image') {
        clipStart = timelineEnd;
        clipLength = info.duration;
      } else {
        clipStart = Math.min(layerEnd, timelineEnd);
        if (timelineEnd - clipStart < 0.2) clipStart = 0;
        clipLength = Math.min(info.duration, timelineEnd - clipStart);
      }

      if (clipLength < 0.2) {
        setLog(`No room left on "${layer.name}" for "${info.name}". Trim existing clips first.`);
        return;
      }

      const clip: AudioClip = {
        id: makeId('clip'),
        path: info.path,
        name: info.name,
        kind: info.kind,
        hasAudio: info.hasAudio,
        // Stills have no real length; let the user extend them across the timeline.
        mediaDuration: info.kind === 'image' ? Math.max(info.duration, 3600) : info.duration,
        start: clipStart,
        end: clipStart + clipLength,
        offset: 0,
        volume: 1
      };
      setLayers(prev => prev.map(item =>
        item.id === layerId ? { ...item, clips: [...item.clips, clip] } : item
      ));

      const kindLabel = info.kind === 'image'
        ? clipStart > baseEnd - 0.01
          ? 'full-screen image after the current ending'
          : 'full-screen image'
        : info.kind === 'video'
          ? clipStart > baseEnd - 0.01
            ? 'full-screen video after the current ending'
            : 'full-screen video'
          : 'audio';
      setLog(`Detected ${info.kind}: added "${info.name}" to the layer as ${kindLabel}.`);
    } catch (error: any) {
      setLog(`Could not add media: ${error?.message || String(error)}`);
    }
  }

  async function addClip(layerId: string) {
    if (!video) return;
    try {
      const mediaPath = await window.studio.openMedia();
      if (!mediaPath) return;
      await addClipFromPath(layerId, mediaPath);
    } catch (error: any) {
      setLog(`Could not open the media picker: ${error?.message || String(error)}`);
    }
  }

  function dropClip(layerId: string, file: File) {
    const mediaPath = window.studio.getPathForFile(file);
    if (mediaPath) void addClipFromPath(layerId, mediaPath);
  }

  function updateLayer(layerId: string, patch: Partial<Pick<AudioLayer, 'muted' | 'volume'>>) {
    setLayers(prev => prev.map(layer => layer.id === layerId ? { ...layer, ...patch } : layer));
  }

  function removeLayer(layerId: string) {
    setLayers(prev => prev.filter(layer => layer.id !== layerId));
  }

  function updateClip(layerId: string, clipId: string, patch: Partial<Pick<AudioClip, 'start' | 'end' | 'offset'>>) {
    if (!video) return;
    const minLength = 0.15;

    setLayers(prev => prev.map(layer => {
      if (layer.id !== layerId) return layer;
      return {
        ...layer,
        clips: layer.clips.map(clip => {
          if (clip.id !== clipId) return clip;

          const nextOffset = clampNumber(
            patch.offset !== undefined ? patch.offset : clip.offset,
            0,
            Math.max(0, clip.mediaDuration - minLength)
          );
          // Video/image clips may sit past the end of the main source: the
          // preview extends the timeline and plays them full-screen after it ends.
          let nextStart = Math.max(0, patch.start !== undefined ? patch.start : clip.start);
          let nextEnd = Math.max(
            nextStart + minLength,
            patch.end !== undefined ? patch.end : clip.end
          );

          nextEnd = Math.min(nextEnd, nextStart + Math.max(0, clip.mediaDuration - nextOffset));
          if (nextEnd - nextStart < minLength) {
            nextStart = Math.max(0, nextEnd - minLength);
          }

          return { ...clip, start: nextStart, end: nextEnd, offset: nextOffset };
        })
      };
    }));
  }

  function removeClip(layerId: string, clipId: string) {
    setLayers(prev => prev.map(layer =>
      layer.id === layerId
        ? { ...layer, clips: layer.clips.filter(clip => clip.id !== clipId) }
        : layer
    ));
  }

  actionsRef.current = {
    newProject: requestNewProject,
    openProject: requestOpenProject,
    saveProject,
    openVideo,
    closeEditor: requestClose,
    checkUpdates
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const actions = actionsRef.current;
      if (!actions) return;
      if (event.key === 'F1') {
        event.preventDefault();
        setAboutOpen(true);
        return;
      }
      if (!event.ctrlKey && !event.metaKey) return;
      const key = event.key.toLowerCase();
      if (key === 's') {
        event.preventDefault();
        void actions.saveProject(event.shiftKey);
      } else if (key === 'n') {
        event.preventDefault();
        actions.newProject();
      } else if (key === 'o') {
        event.preventDefault();
        if (event.shiftKey) actions.openVideo();
        else actions.openProject();
      } else if (key === 'w') {
        event.preventDefault();
        actions.closeEditor();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (target?.closest('.menu-wrap')) return;
      setMenuOpen('');
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, []);

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand-block">
          <div className="brand-mark"><Icon name="film" size={21} /></div>
          <div className="brand-copy">
            <div className="brand-title">Thumbnail <span>Studio</span></div>
            <div className="brand-tag">OFFLINE VIDEO SUITE</div>
          </div>
        </div>

        <nav className="menubar" aria-label="Application menu">
          <div className="menu-wrap">
            <button
              className={`menu-trigger ${menuOpen === 'file' ? 'is-open' : ''}`}
              onClick={() => setMenuOpen(value => value === 'file' ? '' : 'file')}
              aria-haspopup="menu"
              aria-expanded={menuOpen === 'file'}
            >
              File <Icon name="chevron-down" size={13} />
            </button>
            {menuOpen === 'file' && (
              <div className="menu-popover" role="menu">
                <div className="menu-label">Project</div>
                <MenuItem icon="file-plus" label="New Project" hint="Ctrl+N" onClick={requestNewProject} />
                <MenuItem icon="folder-open" label="Open Project…" hint="Ctrl+O" onClick={requestOpenProject} />
                <MenuItem icon="save" label="Save Project" hint="Ctrl+S" onClick={() => void saveProject()} disabled={!video || saving} />
                <MenuItem icon="save-as" label="Save Project As…" hint="Ctrl+Shift+S" onClick={() => void saveProject(true)} disabled={!video || saving} />
                <div className="menu-separator" />
                <MenuItem icon="film" label="Open Video…" hint="Ctrl+Shift+O" onClick={openVideo} disabled={!!busy} />
                <div className="menu-separator" />
                <MenuItem icon="close" label="Close Editor" hint="Ctrl+W" onClick={requestClose} danger />
              </div>
            )}
          </div>

          <div className="menu-wrap">
            <button
              className={`menu-trigger ${menuOpen === 'help' ? 'is-open' : ''} ${updateNotice ? 'has-update' : ''}`}
              onClick={() => setMenuOpen(value => value === 'help' ? '' : 'help')}
              aria-haspopup="menu"
              aria-expanded={menuOpen === 'help'}
            >
              Help <Icon name="chevron-down" size={13} />
            </button>
            {menuOpen === 'help' && (
              <div className="menu-popover menu-popover-right" role="menu">
                <div className="menu-label">Support</div>
                <MenuItem
                  icon="refresh"
                  label={updateNotice ? 'Update available' : 'Check for Updates'}
                  hint={updateNotice ? 'New' : undefined}
                  onClick={checkUpdates}
                />
                <MenuItem icon="info" label="About Us" hint="F1" onClick={() => { setMenuOpen(''); setAboutOpen(true); }} />
                <MenuItem icon="mail" label="Contact Us" onClick={() => { setMenuOpen(''); setContactStatus(''); setContactOpen(true); }} />
                <div className="menu-separator" />
                <div className="menu-footnote">
                  <Icon name="shield" size={14} />
                  AI off by default. Nothing leaves this PC until you turn it on.
                </div>
              </div>
            )}
          </div>
        </nav>

        <div className="topbar-spacer" />

        <div className={`project-pill ${dirty ? 'is-dirty' : ''}`} title={projectPath || 'This project has not been saved yet'}>
          <span className="status-dot" />
          <div className="project-copy">
            <span>{video ? 'CURRENT PROJECT' : 'WORKSPACE'}</span>
            <strong>{video ? projectName : 'No project open'}</strong>
          </div>
          {dirty ? <em>Unsaved</em> : video ? <em className="is-saved">Saved</em> : null}
        </div>

        <button
          className="btn ghost topbar-action"
          onClick={() => void saveProject()}
          disabled={!video || saving}
          title="Save project (Ctrl+S)"
        >
          <Icon name="save" size={16} />
          {saving ? 'Saving…' : 'Save'}
        </button>
        <button className="btn primary" onClick={openVideo} disabled={!!busy}>
          <Icon name="play" size={14} filled />
          {busy || 'Open video'}
        </button>
      </header>

      {busy && (
        <div className="busy-strip"><span className="spinner" />{busy}</div>
      )}

      {!video ? (
        <main className="welcome">
          <section className="welcome-hero">
            <span className="hero-kicker"><Icon name="sparkles" size={14} /> Offline creative suite</span>
            <h1>Cut, caption and export like a studio.</h1>
            <p className="hero-lede">
              Thumbnail Studio removes dead air, finds the best thumbnail and translates captions
              entirely on this PC. No accounts, no uploads and no API keys required. Optional AI is off until you enable it.
            </p>
            <div className="hero-actions">
              <button className="btn primary large" onClick={openVideo} disabled={!!busy}>
                <Icon name="play" size={16} filled /> Open a video
              </button>
              <button className="btn large" onClick={requestOpenProject}>
                <Icon name="folder-open" size={17} /> Open project
              </button>
              <button className="btn ghost large" onClick={resetProject}>
                <Icon name="file-plus" size={17} /> New project
              </button>
            </div>

            <div
              className="drop drop-hero"
              onDragOver={e => e.preventDefault()}
              onDrop={onDrop}
              onClick={openVideo}
              role="button"
              tabIndex={0}
              onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') void openVideo(); }}
            >
              <div className="drop-icon"><Icon name="film" size={26} /></div>
              <div>
                <strong>Drop your video here</strong>
                <span>MP4, MOV, MKV, WEBM, AVI, M4V</span>
              </div>
              <span className="drop-cta">Browse files <Icon name="chevron-down" size={14} /></span>
            </div>

            <div className="welcome-stats">
              <div><Icon name="shield" size={16} /><span><b>100% local</b> processing</span></div>
              <div><Icon name="captions" size={16} /><span><b>Auto captions</b> in 20+ languages</span></div>
              <div><Icon name="layers" size={16} /><span><b>Multi-layer</b> timeline</span></div>
              <div><Icon name="download" size={16} /><span><b>Pro exports</b> up to 4K</span></div>
            </div>
          </section>

          <aside className="welcome-rail">
            <div className="rail-card">
              <span className="eyebrow">Project workflow</span>
              <h3>Everything stays here.</h3>
              <p>Projects save the cut list, caption tracks, layers, thumbnail and export settings in one file.</p>
              <div className="rail-steps">
                <div><i>1</i><span>Open a video or project</span></div>
                <div><i>2</i><span>Review the automatic cuts</span></div>
                <div><i>3</i><span>Save the project, then export</span></div>
              </div>
            </div>
            <div className="rail-card rail-card-accent">
              <Icon name="sparkles" size={18} />
              <h3>Captions that travel.</h3>
              <p>Machine-translate subtitle text offline, then burn it in or export a matching SRT/VTT.</p>
            </div>
          </aside>
        </main>
      ) : (
        <div className="editor">
          <main className="canvas-column">
            <section className="panel stage-panel">
              <div className="panel-head">
                <div>
                  <span className="eyebrow">Program monitor</span>
                  <h2>Preview <span className="panel-badge">Auto-trim applied</span></h2>
                </div>
                <div className="panel-head-actions">
                  <span className="file-chip" title={video.path}>
                    <Icon name="film" size={14} />
                    {video.name}
                  </span>
                  <button className="btn small" onClick={() => window.studio.showItem(video.path)}>Show file</button>
                </div>
              </div>
              <PreviewPlayer
                ref={playerRef}
                src={window.studio.mediaUrl(video.path)}
                duration={video.duration}
                keeps={keeps}
                regions={regions}
                excluded={excluded}
                clipIn={clipIn}
                clipOut={clipOut}
                layers={layers}
                marks={sortedMarks}
                onAddMark={addMark}
                onUpdateRegion={updateRegion}
                onTrimEdge={trimEdge}
                onUpdateClip={updateClip}
                onRemoveClip={removeClip}
                onUpdateLayer={updateLayer}
                onRemoveLayer={removeLayer}
                onAddClip={addClip}
                onDropClip={dropClip}
                onAddLayer={addLayer}
                resolveMediaUrl={window.studio.mediaUrl}
                captions={mappedCues}
                loop={rendering}
                renderPlayback={rendering}
                shortCrop={shortCrop}
                onShortPreviewEnd={label => {
                  if (label.startsWith('Short ')) setShortCrop(null);
                }}
              />
              <div className="timeline-tip">
                Drag the teal clip-edge handles to trim the start or end. Use <b>+ Add mark</b> for a
                custom cut, or <b>+ Add layer</b> for audio, video and images. Visual layer media plays
                full-screen after the current ending.
              </div>
              <div className="meta">
                <div className="stat"><div className="k">Duration</div><div className="v">{fmt(video.duration)}</div></div>
                <div className="stat"><div className="k">Resolution</div><div className="v">{video.width}×{video.height}</div></div>
                <div className="stat"><div className="k">Frame rate</div><div className="v">{video.fps.toFixed(2)} fps</div></div>
                <div className="stat"><div className="k">Audio</div><div className="v">{video.hasAudio ? 'Stereo source' : 'No audio'}</div></div>
              </div>
            </section>

            <section className="panel timeline-panel">
              <div className="panel-head">
                <div>
                  <span className="eyebrow">Timeline</span>
                  <h2>Edit decisions</h2>
                </div>
                <div className="panel-head-actions">
                  <span className="panel-badge">{removedParts.length + markPairs.length + trimmedEdgeCount} cuts</span>
                  <span className="panel-badge is-muted">Output {fmt(outputDuration)}</span>
                </div>
              </div>

              <div className="edit-grid">
                <div className="edit-block">
                  <div className="block-head">
                    <h3>Marks</h3>
                    <button className="btn tiny" onClick={clearMarks} disabled={!marks.length}>Clear all marks</button>
                  </div>
                  <div className="manual-panel">
                    <div className="row">
                      <span className="log block-log">{markHint}</span>
                    </div>
                    {markPairs.length > 0 && (
                      <div className="mark-list">
                        {markPairs.map(pair => (
                          <div className="mark-row" key={pair.firstId}>
                            <div>
                              <div>
                                <b>{fmtPrecise(pair.start)} → {fmtPrecise(pair.end)}</b>
                                <em className="pill type-manual">mark</em>
                              </div>
                              <div className="sub">Marked range is removed · {(pair.end - pair.start).toFixed(1)}s</div>
                            </div>
                            <button
                              className="btn small"
                              onClick={() => removeMarkPair(pair.firstId, pair.secondId, pair.start, pair.end)}
                            >
                              Remove
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                    {pendingMark && (
                      <div className="mark-row mark-row-pending">
                        <div>
                          <div>
                            <b>{fmtPrecise(pendingMark.time)}</b>
                            <em className="pill type-manual">mark</em>
                          </div>
                          <div className="sub">Waiting for the second mark to finish this cut</div>
                        </div>
                        <button className="btn small" onClick={removePendingMark}>Remove</button>
                      </div>
                    )}
                  </div>
                </div>

                <div className="edit-block">
                  <div className="block-head">
                    <h3>Detected cuts</h3>
                    <span className="panel-note">Click a row to keep or remove it</span>
                  </div>
                  <div className="row" style={{ marginBottom: 8 }}>
                    <button className="btn tiny" onClick={() => setAll(true)} disabled={!regions.length}>Remove all</button>
                    <button className="btn tiny" onClick={() => setAll(false)} disabled={!regions.length}>Keep all</button>
                    <button className="btn tiny" onClick={resetRegions} disabled={!detectedRegions.length}>Reset to auto-detect</button>
                  </div>
                  <div className="timeline">
                    {!regions.length && <div className="log">No repetitive or silent sections detected. Use + Add mark under the timeline to make your own cut.</div>}
                    {orderedRegions.map(({ region, index }) => (
                      <div
                        key={index}
                        className={`region ${excluded.has(index) ? 'keep' : ''}`}
                        onClick={() => toggle(index)}
                        title="Click to switch between removing and keeping this section"
                      >
                        <span>
                          {fmt(region.start)} → {fmt(region.end)}
                          <em className={`pill type-${region.type}`}>{region.type}</em>
                          · {region.reason}
                        </span>
                        <span className="region-actions">
                          <button
                            className="btn tiny cut-play"
                            onClick={event => {
                              event.stopPropagation();
                              previewCut(region.start, region.end, 'detected cut');
                            }}
                            title="Play this section in the preview without restoring it"
                          >
                            ▶ Play
                          </button>
                          <span>{excluded.has(index) ? 'KEEP' : 'REMOVE'}</span>
                        </span>
                      </div>
                    ))}
                  </div>
                  <div className="log block-log">
                    {activeRegions.length
                      ? `Will remove ${activeRegions.length} section${activeRegions.length === 1 ? '' : 's'} (~${fmt(removedSeconds)}).`
                      : 'Nothing will be removed — exporting the full video.'}
                  </div>
                </div>
              </div>

              <div className="edit-block removed-block">
                <div className="block-head">
                  <h3>Removed parts</h3>
                  <span className="panel-note">
                    {totalRemovedParts
                      ? `${totalRemovedParts} section${totalRemovedParts === 1 ? '' : 's'} currently cut out`
                      : 'Nothing is removed right now'}
                  </span>
                  <button className="btn tiny" onClick={restoreAll} disabled={!totalRemovedParts}>Add all back</button>
                </div>
                <div className="removed-list">
                  {clipIn > 0.05 && (
                    <div className="removed-row">
                      <div>
                        <div>
                          <b>0:00.0 → {fmtPrecise(clipIn)}</b>
                          <em className="pill type-manual">trim</em>
                        </div>
                        <div className="sub">Clip trimmed at the start · {clipIn.toFixed(1)}s cut</div>
                      </div>
                      <div className="removed-actions">
                        <button className="btn tiny cut-play" onClick={() => previewCut(0, clipIn, 'trimmed start')}>
                          ▶ Play
                        </button>
                        <button className="btn primary small" onClick={() => setClipIn(0)}>+ Add back</button>
                      </div>
                    </div>
                  )}
                  {video && clipOut < video.duration - 0.05 && (
                    <div className="removed-row">
                      <div>
                        <div>
                          <b>{fmtPrecise(clipOut)} → {fmtPrecise(video.duration)}</b>
                          <em className="pill type-manual">trim</em>
                        </div>
                        <div className="sub">Clip trimmed at the end · {(video.duration - clipOut).toFixed(1)}s cut</div>
                      </div>
                      <div className="removed-actions">
                        <button className="btn tiny cut-play" onClick={() => previewCut(clipOut, video.duration, 'trimmed end')}>
                          ▶ Play
                        </button>
                        <button className="btn primary small" onClick={() => setClipOut(video.duration)}>+ Add back</button>
                      </div>
                    </div>
                  )}
                  {removedParts.map(({ region, index }) => (
                    <div className="removed-row" key={index}>
                      <div>
                        <div>
                          <b>{fmtPrecise(region.start)} → {fmtPrecise(region.end)}</b>
                          <em className={`pill type-${region.type}`}>{region.type}</em>
                        </div>
                        <div className="sub">{region.reason} · {(region.end - region.start).toFixed(1)}s cut</div>
                      </div>
                      <div className="removed-actions">
                        <button
                          className="btn tiny cut-play"
                          onClick={() => previewCut(region.start, region.end, `${region.type} cut`)}
                        >
                          ▶ Play
                        </button>
                        <button className="btn primary small" onClick={() => restoreRegion(index)}>+ Add back</button>
                      </div>
                    </div>
                  ))}
                  {markPairs.map(pair => (
                    <div className="removed-row" key={pair.firstId}>
                      <div>
                        <div>
                          <b>{fmtPrecise(pair.start)} → {fmtPrecise(pair.end)}</b>
                          <em className="pill type-manual">mark</em>
                        </div>
                        <div className="sub">Marked section · {(pair.end - pair.start).toFixed(1)}s cut</div>
                      </div>
                      <div className="removed-actions">
                        <button
                          className="btn tiny cut-play"
                          onClick={() => previewCut(pair.start, pair.end, 'marked cut')}
                        >
                          ▶ Play
                        </button>
                        <button
                          className="btn primary small"
                          onClick={() => removeMarkPair(pair.firstId, pair.secondId, pair.start, pair.end)}
                        >
                          + Add back
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="layer-summary">
                {layers.length
                  ? `${layers.length} layer${layers.length === 1 ? '' : 's'}, ${totalLayerClips} clip${totalLayerClips === 1 ? '' : 's'}. Audio is mixed into the export; videos and images play full-screen after the current ending.`
                  : 'Use “+ Add layer” under the timeline to add audio, video or an image. The file type is detected automatically.'}
              </div>
            </section>
          </main>

          <aside className="inspector">
            <AIPanel
              video={video}
              cues={subtitleTiming === 'source' ? displayCues : []}
              keeps={keeps}
              outputDir={renderOpts.outputDir || settings?.outputDir || ''}
              settings={settings}
              onSettings={next => setSettings(next)}
              shorts={shorts}
              onShorts={setShorts}
              assistant={assistant}
              onAssistant={setAssistant}
              thumbnailCandidates={thumbnailCandidates}
              onThumbnailCandidates={setThumbnailCandidates}
              thumbnailOverlay={thumbnailOverlay}
              onThumbnailOverlay={setThumbnailOverlay}
              onThumbnail={result => { void applyComposedThumbnail(result); }}
              onCaptions={applyAutoCaptionTrack}
              onUseTitle={title => {
                setProjectName(title);
                showToast('Project name updated');
              }}
              onNotify={message => {
                setLog(message);
                showToast(message);
              }}
            />

            <section className="panel inspector-card">
              <div className="panel-head compact">
                <div>
                  <span className="eyebrow">Cover art</span>
                  <h2>Thumbnail</h2>
                </div>
                <span className={`source-chip ${thumbnail?.source === 'manual' ? 'is-manual' : ''}`}>
                  {thumbnail?.source === 'manual' ? 'Manual' : 'Auto'}
                </span>
              </div>
              {thumbUrl ? (
                <img
                  className="thumb"
                  src={thumbUrl}
                  alt={thumbnail?.source === 'manual' ? 'Your chosen thumbnail' : 'Automatically selected thumbnail'}
                />
              ) : (
                <div className="thumb placeholder"><Icon name="image" size={28} /><span>No thumbnail yet</span></div>
              )}
              {thumbnail && (
                <div className="log card-log">
                  {thumbnail.source === 'manual' ? (
                    <>Chosen image saved as: {thumbnail.path}</>
                  ) : (
                    <>
                      {thumbnail.path}
                      <br />
                      {thumbnail.source} · {Math.round(thumbnail.confidence * 100)}% confidence · frame at {fmt(thumbnail.frameTime)}
                    </>
                  )}
                </div>
              )}
              <div className="row card-actions">
                <button
                  className="btn"
                  onClick={chooseThumbnail}
                  disabled={!video || !!thumbnailBusy}
                  title="Pick an image from your computer and use it as the thumbnail"
                >
                  <Icon name="image" size={15} /> {thumbnailBusy || 'Choose image…'}
                </button>
                <button
                  className="btn ghost"
                  onClick={chooseAutoThumbnail}
                  disabled={!video || !!thumbnailBusy}
                  title="Let Thumbnail Studio pick a frame from the video again"
                >
                  Auto-select
                </button>
              </div>
              {video && (
                <ThumbnailAiPanel
                  video={video}
                  aiEnabled={settings?.aiEnabled ?? false}
                  cues={subtitleTiming === 'source' ? displayCues : []}
                  outputDir={renderOpts.outputDir || settings?.outputDir || ''}
                  candidates={thumbnailCandidates}
                  overlay={thumbnailOverlay}
                  onCandidates={setThumbnailCandidates}
                  onOverlay={setThumbnailOverlay}
                  onResult={result => { void applyComposedThumbnail(result); }}
                  onNotify={message => {
                    setLog(message);
                    showToast(message);
                  }}
                />
              )}
              <div className="log card-hint">
                PNG, JPG, WebP, GIF or AVIF. Your pick is saved next to the automatic thumbnail
                and only changes the cover, never the video.
              </div>
            </section>

            <section className="panel inspector-card">
              <div className="panel-head compact">
                <div>
                  <span className="eyebrow">Accessibility</span>
                  <h2>Captions</h2>
                </div>
                {subtitleCues.length > 0 && <span className="source-chip is-caption">{mappedCues.length} live</span>}
              </div>
              <div
                className="subtitle-panel"
                onDragOver={event => {
                  event.preventDefault();
                  event.dataTransfer.dropEffect = 'copy';
                }}
                onDrop={onSubtitleDrop}
                title="Drop an SRT or VTT file here to import subtitles"
              >
                <div className="row">
                  <button
                    className="btn"
                    onClick={generateCaptions}
                    disabled={subtitleBusy || !video.hasAudio}
                    title={video.hasAudio
                      ? 'Transcribe the audio locally with the bundled offline speech model'
                      : 'This video has no audio track to transcribe'}
                  >
                    <Icon name="captions" size={15} /> {subtitleBusy ? 'Working…' : 'Generate captions'}
                  </button>
                  <button
                    className="btn"
                    onClick={importCaptions}
                    disabled={subtitleBusy}
                    title="Import an SRT/VTT caption track. It can then be machine-translated to another language below."
                  >
                    Import SRT / VTT
                  </button>
                  <button
                    className="btn"
                    onClick={exportSubtitleFile}
                    disabled={!subtitleCues.length || subtitleBusy || translationBusy}
                    title="Save the captions shown here as an SRT or VTT file, timed to the edited output"
                  >
                    <Icon name="download" size={15} /> Export subtitle
                  </button>
                  <button className="btn ghost" onClick={clearCaptions} disabled={!subtitleTracks.length || subtitleBusy}>
                    Clear
                  </button>
                </div>
                {subtitleStatus && <div className="subtitle-status">{subtitleStatus}</div>}
                {subtitleCues.length ? (
                  <>
                    <div className="subtitle-meta">
                      <span>
                        <b>{displayCues.length}</b> caption{displayCues.length === 1 ? '' : 's'} ·{' '}
                        {translatedCues
                          ? `${subtitleLanguageLabel(displayLanguage)} (translated)`
                          : subtitleLabel}
                      </span>
                      <span
                        className="pill type-manual"
                        title={subtitleTiming === 'source'
                          ? `${displayCues.length - mappedCues.length} caption${displayCues.length - mappedCues.length === 1 ? '' : 's'} fall inside removed cuts and are hidden.`
                          : 'Captions already timed to the edited output.'}
                      >
                        {mappedCues.length} after cuts
                      </span>
                    </div>
                    {subtitleTracks.length > 1 && (
                      <div className="subtitle-timing">
                        <label htmlFor="subtitle-source">Caption source</label>
                        <select
                          id="subtitle-source"
                          value={activeSubtitleTrack?.id ?? ''}
                          onChange={event => selectSubtitleTrack(event.target.value)}
                          disabled={translationBusy}
                          title="Choose which imported or generated captions are translated."
                        >
                          {subtitleTracks.map(track => (
                            <option key={track.id} value={track.id}>
                              {subtitleLanguageLabel(track.language)} — {track.name}
                              {track.origin === 'auto' ? ' (auto)' : ''}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                    <div className="subtitle-timing">
                      <label htmlFor="subtitle-language">Caption language</label>
                      <select
                        id="subtitle-language"
                        value={captionTargetLanguage}
                        onChange={event => changeCaptionLanguage(event.target.value)}
                        disabled={translationBusy}
                        title="Choose the language shown in the preview and burned into the export. Translation runs on this PC; the video audio is never changed."
                      >
                        <option value="original">Original — {subtitleLanguageLabel(subtitleLanguage)}</option>
                        {TRANSLATABLE_LANGUAGES.map(language => (
                          <option key={language.code} value={language.code}>
                            {language.label}
                            {language.code === sourceLanguage ? ' (already this language)' : ''}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="log card-log">
                      {translationBusy
                        ? (subtitleStatus || `Translating captions to ${subtitleLanguageLabel(captionTargetLanguage)}…`)
                        : translatedCues
                          ? `Showing ${subtitleLanguageLabel(displayLanguage)} machine-translated captions. The video audio stays in its original language.`
                          : `Showing ${subtitleLanguageLabel(displayLanguage)} captions. Pick another caption language to translate them on this PC — the video audio is never translated or changed.`}
                    </div>
                    <div className="subtitle-timing">
                      <label htmlFor="subtitle-timing">Caption timing</label>
                      <select
                        id="subtitle-timing"
                        value={subtitleTiming}
                        onChange={event => updateSubtitleTiming(event.target.value as SubtitleTiming)}
                      >
                        <option value="source">Original video — auto-sync to cuts</option>
                        <option value="output">Already timed to the edited output</option>
                      </select>
                    </div>
                    <div className="subtitle-lines">
                      {displayCues.slice(0, 4).map(cue => (
                        <div className="subtitle-line" key={cue.id}>
                          <span>{fmtPrecise(cue.start)}</span>
                          <p>{cue.text}</p>
                        </div>
                      ))}
                      {displayCues.length > 4 && (
                        <div className="subtitle-line sub"><span /> <p>+{displayCues.length - 4} more…</p></div>
                      )}
                    </div>
                  </>
                ) : (
                  <div className="log card-hint">
                    Generate captions from the audio entirely on this PC, or drop an SRT/VTT file
                    here. Imported captions are timed to the original video and follow every cut
                    automatically. Choose a caption language to machine-translate the text — the
                    audio is never translated or replaced.
                  </div>
                )}
              </div>
            </section>

            <section className="panel inspector-card export-card">
              <div className="panel-head compact">
                <div>
                  <span className="eyebrow">Delivery</span>
                  <h2>Export</h2>
                </div>
                <span className="source-chip">{renderOpts.resolution === 'source' ? 'Source' : renderOpts.resolution.toUpperCase()}</span>
              </div>
              <div className="form">
                <div>
                  <label>Resolution</label>
                  <select value={renderOpts.resolution} onChange={e => setRenderOpts(o => ({ ...o, resolution: e.target.value as any }))}>
                    <option value="source">Source</option>
                    <option value="360p">360p</option>
                    <option value="480p">480p</option>
                    <option value="720p">720p</option>
                    <option value="1080p">1080p</option>
                    <option value="1440p">1440p</option>
                    <option value="4k">4K UHD (upscaled if source is lower)</option>
                  </select>
                </div>
                <div>
                  <label>Quality</label>
                  <select value={renderOpts.quality} onChange={e => setRenderOpts(o => ({ ...o, quality: e.target.value as any }))}>
                    <option value="high">High (CRF 18)</option>
                    <option value="balanced">Balanced (CRF 23)</option>
                    <option value="fast">Fast / small (CRF 28)</option>
                  </select>
                </div>
                <div>
                  <label>Frame rate</label>
                  <select value={renderOpts.fps} onChange={e => setRenderOpts(o => ({ ...o, fps: e.target.value as any }))}>
                    <option value="source">Match source</option>
                    <option value="24">24 fps</option>
                    <option value="30">30 fps</option>
                    <option value="60">60 fps</option>
                  </select>
                </div>
                <div>
                  <label>Audio bitrate</label>
                  <select value={renderOpts.audioBitrate} onChange={e => setRenderOpts(o => ({ ...o, audioBitrate: e.target.value as any }))}>
                    <option value="192k">192 kbps</option>
                    <option value="320k">320 kbps</option>
                  </select>
                </div>
              </div>
              <button className="btn output-picker" onClick={pickOutput} title="Choose where renders and thumbnails are saved">
                <Icon name="folder-open" size={15} />
                <span><em>Output folder</em>{renderOpts.outputDir || 'Choose folder'}</span>
              </button>
              <button
                className="btn primary render-button"
                onClick={render}
                disabled={!!busy || !keeps.length}
                title={!keeps.length ? 'Every section is set to REMOVE' : undefined}
              >
                <Icon name="play" size={15} filled /> Render &amp; save
              </button>
              {progress > 0 && <div className="progress" style={{ marginTop: 12 }}><span style={{ width: `${progress}%` }} /></div>}
              {rendering && (
                <div className="render-preview-note">
                  Playing the full edited video in the preview while it renders — cuts, layers and captions included.
                </div>
              )}
              {output && (
                <div className="row result-actions">
                  <button className="btn small" onClick={() => window.studio.openPath(renderOpts.outputDir)}>Open folder</button>
                  <button className="btn small" onClick={() => window.studio.showItem(output)}>Show file</button>
                  <button className="btn small" onClick={() => setShowResult(value => !value)}>
                    {showResult ? 'Hide video' : 'Play video'}
                  </button>
                </div>
              )}
              {output && showResult && (
                <video
                  key={output}
                  className="result-video"
                  src={window.studio.mediaUrl(output)}
                  controls
                  autoPlay
                />
              )}
              {log && <div className="log card-log">{log}</div>}
            </section>

            <AssistantPanel
              video={video}
              aiEnabled={settings?.aiEnabled ?? false}
              cues={subtitleTiming === 'source' ? displayCues : []}
              value={assistant}
              onChange={setAssistant}
              onUseTitle={title => {
                setProjectName(title);
                showToast('Project name updated');
              }}
              onNotify={message => {
                setLog(message);
                showToast(message);
              }}
            />

            <ShortsPanel
              video={video}
              cues={subtitleTiming === 'source' ? displayCues : []}
              keeps={keeps}
              outputDir={renderOpts.outputDir || settings?.outputDir || ''}
              state={shorts}
              onChange={setShorts}
              onPreview={previewCut}
              onNotify={message => {
                setLog(message);
                showToast(message);
              }}
            />
          </aside>
        </div>
      )}

      <footer className="statusbar">
        <span><i className={`status-dot ${video ? 'is-live' : ''}`} />{video ? 'Editor ready' : 'No media loaded'}</span>
        <span className="statusbar-sep" />
        <span>{layers.length} layer{layers.length === 1 ? '' : 's'} · {subtitleTracks.length} caption track{subtitleTracks.length === 1 ? '' : 's'}</span>
        <span className="statusbar-spacer" />
        <span>{projectPath ? projectPath.split(/[\\/]/).pop() : 'Project not saved'}</span>
        <span className="statusbar-sep" />
        <span>v{appInfo?.version ?? '0.4.0'} · Offline</span>
      </footer>

      <div className={`toast ${toast ? 'is-visible' : ''}`} role="status">
        <Icon name="check" size={15} /> {toast}
      </div>

      <Modal
        open={!!pendingIntent}
        title={
          pendingIntent?.kind === 'close'
            ? 'Save changes before closing?'
            : pendingIntent?.kind === 'new'
              ? 'Save changes before starting a new project?'
              : pendingIntent?.kind === 'open-project'
                ? 'Save changes before opening another project?'
                : 'Save changes before opening another video?'
        }
        eyebrow="Unsaved project"
        icon="alert-triangle"
        tone="danger"
        dismissable={false}
        onClose={() => setPendingIntent(null)}
        footer={
          <>
            <button className="btn ghost" onClick={() => setPendingIntent(null)} disabled={saving}>Cancel</button>
            <button
              className="btn soft-danger"
              onClick={() => { if (pendingIntent) void runIntent(pendingIntent); }}
              disabled={saving}
            >
              Don’t save
            </button>
            <button className="btn primary" onClick={() => void saveThenRunIntent()} disabled={saving}>
              <Icon name="save" size={15} /> {saving ? 'Saving…' : 'Save project'}
            </button>
          </>
        }
      >
        <p>
          <b>{projectName}</b> has work that has not been saved yet. Save the project so the cut list,
          captions, layers, thumbnail and export settings can be restored later.
        </p>
        <div className="save-summary">
          <div><span>Project</span><strong>{projectPath || 'Not saved yet'}</strong></div>
          <div><span>Video</span><strong>{video?.name || 'No video'}</strong></div>
          <div><span>Changes</span><strong>{regions.length} cuts · {subtitleTracks.length} caption tracks · {layers.length} layers</strong></div>
        </div>
        <p className="modal-hint">
          If you choose “Don’t save”, those changes are lost. Exporting a video does not save the project.
        </p>
      </Modal>

      <Modal
        open={aboutOpen}
        title="Thumbnail Studio"
        eyebrow="About us"
        icon="film"
        onClose={() => setAboutOpen(false)}
        footer={
          <>
            <button className="btn" onClick={() => { setAboutOpen(false); setContactStatus(''); setContactOpen(true); }}>
              <Icon name="mail" size={15} /> Contact us
            </button>
            <button className="btn primary" onClick={() => setAboutOpen(false)}>Done</button>
          </>
        }
      >
        <div className="about-hero">
          <div className="about-logo"><Icon name="film" size={30} /></div>
          <div>
            <span className="eyebrow">Version {appInfo?.version ?? '0.4.0'} · Stable</span>
            <h3>Offline video editing, captions and thumbnails.</h3>
            <p>A private creative suite that never uploads your media.</p>
          </div>
        </div>
        <ul className="about-list">
          <li><Icon name="check" size={14} /> Automatic dead-air and duplicate removal</li>
          <li><Icon name="check" size={14} /> Offline speech recognition and 20+ language caption translation</li>
          <li><Icon name="check" size={14} /> Multi-layer timeline with images, video and audio</li>
          <li><Icon name="check" size={14} /> Face-aware AI thumbnails and vertical Auto-Shorts</li>
          <li><Icon name="check" size={14} /> One-click AI Panel for a short, thumbnail, title, description and tags</li>
          <li><Icon name="check" size={14} /> Offline AI assistant for titles, descriptions and chapters</li>
          <li><Icon name="check" size={14} /> Thumbnail selection, subtitle export and up to 4K rendering</li>
        </ul>
        <p className="modal-hint">
          AI is off by default. Choose a local GGUF model to run entirely offline, or turn on Google AI with your own free-tier key. Local models are optional and never uploaded. Import any GGUF model
          in the AI Panel or AI Assistant card, and remove it any time to free disk space.
        </p>
        <div className="about-meta">
          <div><span>Designed &amp; built by</span><strong>{DEVELOPER_NAME}</strong></div>
          <div><span>Contact</span><strong>{DEVELOPER_EMAIL}</strong></div>
          <div><span>License</span><strong>MIT</strong></div>
          <div><span>Privacy</span><strong>Off by default</strong></div>
        </div>
      </Modal>

      <Modal
        open={updatesOpen}
        title={updateBusy
          ? 'Checking for updates…'
          : updateReady
            ? 'Update ready to install'
            : updateInfo
              ? updateInfo.upToDate ? 'You’re up to date' : 'A new version is available'
              : 'Check for updates'}
        eyebrow="Release channel"
        icon="refresh"
        tone={updateInfo && !updateInfo.upToDate ? 'success' : 'default'}
        onClose={() => setUpdatesOpen(false)}
        footer={
          <>
            <button className="btn" onClick={() => void checkUpdates()} disabled={updateBusy || downloadingUpdate}>
              <Icon name="refresh" size={15} /> Check again
            </button>
            {updateInfo && !updateInfo.upToDate && !updateReady && updateInfo.installerUrl && (
              <button className="btn primary" onClick={() => void downloadUpdate()} disabled={downloadingUpdate}>
                <Icon name="download" size={15} />
                {downloadingUpdate ? 'Downloading…' : 'Download update'}
              </button>
            )}
            {updateReady && (
              <button className="btn primary" onClick={() => void installUpdate()}>
                <Icon name="refresh" size={15} /> Install update &amp; restart
              </button>
            )}
            <button className="btn" onClick={() => setUpdatesOpen(false)}>Close</button>
          </>
        }
      >
        {updateBusy ? (
          <div className="update-check"><span className="spinner" /> Checking the official release channel…</div>
        ) : updateError ? (
          <div className="form-status is-error">Could not update: {updateError}</div>
        ) : updateInfo ? (
          <>
            <div className="version-compare">
              <div><span>Installed</span><strong>v{updateInfo.currentVersion}</strong></div>
              <span className="version-arrow">→</span>
              <div><span>{updateInfo.offline ? 'Bundled' : 'Latest release'}</span><strong>v{updateInfo.latestVersion}</strong></div>
              <span className={`version-state ${updateInfo.upToDate ? 'is-ok' : 'is-new'}`}>
                {updateInfo.upToDate ? 'Up to date' : 'Update available'}
              </span>
            </div>
            <p>{updateInfo.notes}</p>
            {(downloadingUpdate || updateReady || updateProgress) && (
              <div className="update-progress">
                <div className="progress"><span style={{ width: `${updateProgress?.percent ?? 0}%` }} /></div>
                <span>{updateProgress?.detail || (updateReady ? 'Update is ready.' : 'Preparing…')}</span>
              </div>
            )}
            {!updateInfo.upToDate && updateInfo.downloadUrl && (
              <button className="btn tiny ghost" onClick={() => void window.studio.openExternal(updateInfo.downloadUrl)}>
                <Icon name="external-link" size={14} /> Open release page instead
              </button>
            )}
            <p className="modal-hint">
              Updates install over this app in place. Your projects, captions, settings and saved keys stay on
              this PC. Only public release metadata and the verified installer are downloaded; no media is
              uploaded. {updateInfo.offline ? 'The online check was unavailable, so this result came from the bundled manifest.' : ''}
            </p>
          </>
        ) : (
          <p>Run a check to compare this build with the newest published release.</p>
        )}
      </Modal>

      <Modal
        open={contactOpen}
        title="Report a problem"
        eyebrow="Contact us"
        icon="mail"
        wide
        onClose={() => setContactOpen(false)}
        footer={
          <>
            <button className="btn" onClick={() => void copyReport()}>
              <Icon name="copy" size={15} /> Copy report
            </button>
            <button className="btn primary" onClick={() => void sendReport()}>
              <Icon name="mail" size={15} /> Email the developer
            </button>
          </>
        }
      >
        <p>
          Describe what went wrong. The message opens directly in your email app addressed to the
          developer, with version and project diagnostics attached so the problem can be reproduced.
          You can also include a photo or a short video of the problem.
        </p>
        <textarea
          className="text-input report-input"
          value={contactText}
          onChange={event => setContactText(event.target.value)}
          placeholder="What happened? What did you expect? Which video or caption file were you using?"
          rows={6}
        />
        <div
          className="report-attachment"
          onDragOver={event => event.preventDefault()}
          onDrop={event => void dropReportAttachment(event)}
        >
          <div className="report-attachment-head">
            <div>
              <strong>Screenshot or video <span>optional</span></strong>
              <p>Show the problem in action. The file is attached to the email draft and is never uploaded anywhere else.</p>
            </div>
            {contactAttachment && (
              <button
                type="button"
                className="btn small"
                onClick={() => void chooseReportAttachment()}
                disabled={attachmentBusy}
              >
                Replace
              </button>
            )}
          </div>
          {contactAttachment ? (
            <div className="attachment-card">
              {contactAttachment.kind === 'image' ? (
                <img
                  className="attachment-preview"
                  src={window.studio.mediaUrl(contactAttachment.path)}
                  alt=""
                />
              ) : (
                <div className="attachment-preview is-video"><Icon name="film" size={20} /></div>
              )}
              <div className="attachment-meta">
                <strong title={contactAttachment.name}>{contactAttachment.name}</strong>
                <span>
                  {contactAttachment.kind === 'image' ? 'Photo' : 'Video'} · {formatFileSize(contactAttachment.size)}
                </span>
              </div>
              <button
                type="button"
                className="icon-btn danger"
                title="Remove attachment"
                onClick={() => { setContactAttachment(null); setContactStatus(''); }}
              >
                <Icon name="x" size={14} />
              </button>
            </div>
          ) : (
            <button
              type="button"
              className="report-drop"
              onClick={() => void chooseReportAttachment()}
              disabled={attachmentBusy}
            >
              <span className="report-drop-icons">
                <Icon name="image" size={18} />
                <Icon name="film" size={18} />
              </span>
              <span className="report-drop-text">
                <strong>{attachmentBusy ? 'Reading file…' : 'Add a photo or video'}</strong>
                <em>PNG, JPG, WebP, MP4, MOV, WebM · up to {Math.round(REPORT_ATTACHMENT_LIMIT / (1024 * 1024))} MB</em>
              </span>
              <span className="report-drop-action">Browse</span>
            </button>
          )}
        </div>
        <div className="contact-card">
          <Icon name="mail" size={18} />
          <div><span>Direct to the developer</span><strong>{DEVELOPER_NAME}</strong><em>{DEVELOPER_EMAIL}</em></div>
          <span className="contact-badge">Replies welcome</span>
        </div>
        {contactStatus && <div className="form-status">{contactStatus}</div>}
        <details className="diagnostics">
          <summary>Diagnostics included in the report</summary>
          <pre>{buildReport()}</pre>
        </details>
      </Modal>
    </div>
  );
}
