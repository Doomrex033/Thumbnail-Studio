import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent
} from 'react';
import type {
  AudioClip,
  AudioLayer,
  CropRect,
  PreviewRangeOptions,
  SubtitleCue,
  TimelineMark,
  TrimRegion
} from '../../shared/types';
import { clipIsActive, mediaEnd, outputTimeForPlayback } from '../../shared/audio';
import { isTimeKept, snapToKeep, totalKept, type KeepSegment } from '../../shared/timeline';
import { activeCueAt } from '../../shared/subtitles';

type Edge = 'start' | 'end';

interface PreviewPlayerProps {
  src: string;
  duration: number;
  keeps: KeepSegment[];
  regions: TrimRegion[];
  excluded: Set<number>;
  clipIn: number;
  clipOut: number;
  layers: AudioLayer[];
  marks: TimelineMark[];
  onAddMark: () => void;
  onUpdateRegion: (index: number, patch: Partial<Pick<TrimRegion, 'start' | 'end'>>) => void;
  onTrimEdge: (edge: Edge, time: number) => void;
  onUpdateClip: (layerId: string, clipId: string, patch: Partial<Pick<AudioClip, 'start' | 'end' | 'offset'>>) => void;
  onRemoveClip: (layerId: string, clipId: string) => void;
  onUpdateLayer: (layerId: string, patch: Partial<Pick<AudioLayer, 'muted' | 'volume'>>) => void;
  onRemoveLayer: (layerId: string) => void;
  onAddClip: (layerId: string) => void;
  onDropClip: (layerId: string, file: File) => void;
  onAddLayer: () => void;
  resolveMediaUrl?: (path: string) => string;
  /** Output-timed captions, shown over the preview frame. */
  captions?: SubtitleCue[];
  /** Restart the edited preview when the render playback reaches the end. */
  loop?: boolean;
  /** True while an export is running so the badge explains the playback. */
  renderPlayback?: boolean;
  /** Planned vertical crop, used only while a Short is previewing. */
  shortCrop?: CropRect | null;
  /** Fired when a Short preview finishes so the editor can leave 9:16 mode. */
  onShortPreviewEnd?: (label: string) => void;
}

export interface PreviewPlayerHandle {
  getTime: () => number;
  seekTo: (time: number) => void;
  play: () => void;
  pause: () => void;
  /** Play a raw source range, ignoring removals, without changing the edit. */
  playRange: (start: number, end: number, label?: string, options?: PreviewRangeOptions) => void;
}

type DragState =
  | { kind: 'region'; index: number; edge: Edge }
  | { kind: 'edge'; edge: Edge }
  | { kind: 'clip-trim'; layerId: string; clipId: string; edge: Edge; originStart: number; originEnd: number; originOffset: number; mediaDuration: number; timelineDuration: number }
  | { kind: 'clip-move'; layerId: string; clipId: string; originStart: number; length: number; grabTime: number; timelineDuration: number };

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const secs = Math.floor(seconds % 60);
  if (hours > 0) return `${hours}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  return `${minutes}:${String(secs).padStart(2, '0')}`;
}

export const PreviewPlayer = forwardRef<PreviewPlayerHandle, PreviewPlayerProps>(function PreviewPlayer({
  src,
  duration,
  keeps,
  regions,
  excluded,
  clipIn,
  clipOut,
  layers,
  marks,
  onAddMark,
  onUpdateRegion,
  onTrimEdge,
  onUpdateClip,
  onRemoveClip,
  onUpdateLayer,
  onRemoveLayer,
  onAddClip,
  onDropClip,
  onAddLayer,
  resolveMediaUrl = value => value,
  captions = [],
  loop = false,
  renderPlayback = false,
  shortCrop = null,
  onShortPreviewEnd
}, ref) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const timelineRef = useRef<HTMLDivElement>(null);
  const mediaRefs = useRef<Map<string, HTMLMediaElement>>(new Map());
  const seekingUntilRef = useRef(0);
  const laneDraggingRef = useRef(false);
  const dragRef = useRef<DragState | null>(null);
  const lastUiUpdateRef = useRef(0);
  const lastFrameRef = useRef(0);
  const timeRef = useRef(0);
  const playingRef = useRef(false);
  const mutedRef = useRef(false);
  const rangeRef = useRef<{ start: number; end: number } | null>(null);
  const loopRef = useRef(false);

  const keepsRef = useRef(keeps);
  const layersRef = useRef(layers);
  const durationRef = useRef(duration);
  const baseEndRef = useRef(0);
  const playbackEndRef = useRef(0);
  const layoutEndRef = useRef(1);
  keepsRef.current = keeps;
  layersRef.current = layers;
  durationRef.current = duration > 0 ? duration : videoRef.current?.duration || 0;

  const [currentTime, setCurrentTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  const [rangeActive, setRangeActive] = useState(false);
  const [rangeLabel, setRangeLabel] = useState('');
  const [shortActive, setShortActive] = useState(false);
  const [sourceSize, setSourceSize] = useState({ width: 0, height: 0 });
  const shortActiveRef = useRef(false);
  loopRef.current = loop;

  const setShortMode = useCallback((value: boolean) => {
    shortActiveRef.current = value;
    setShortActive(value);
  }, []);

  const baseEnd = keeps.length ? keeps[keeps.length - 1][1] : 0;
  const maxClipEnd = useMemo(() => mediaEnd(layers), [layers]);
  const layoutDuration = Math.max(durationRef.current || 0, maxClipEnd, 0.001);
  const playbackEnd = Math.max(baseEnd, maxClipEnd);
  const extension = keeps.length ? Math.max(0, maxClipEnd - baseEnd) : 0;
  baseEndRef.current = baseEnd;
  playbackEndRef.current = playbackEnd;
  layoutEndRef.current = layoutDuration;

  const outputDuration = useMemo(() => totalKept(keeps) + extension, [keeps, extension]);
  const sourceDuration = durationRef.current || 1;
  const clipInClamped = clamp(clipIn, 0, sourceDuration);
  const clipOutClamped = clamp(clipOut, 0, sourceDuration);

  /** Keep the main video and every layer clip aligned with the timeline clock. */
  const syncMedia = useCallback((time: number, isPlaying: boolean) => {
    const video = videoRef.current;
    const keptList = keepsRef.current;
    const mainEnd = baseEndRef.current;
    // A cut preview plays the raw source range without skipping removals, so
    // the base video keeps playing even inside a cut or past the last keep.
    const continuous = !!rangeRef.current;
    const inMain = continuous
      ? time <= (durationRef.current || Number.POSITIVE_INFINITY)
      : time < mainEnd - 0.001 && isTimeKept(keptList, time);

    if (video) {
      video.muted = mutedRef.current;
      if (isPlaying && inMain) {
        if (video.paused) video.play().catch(() => undefined);
        if (Math.abs(video.currentTime - time) > 0.25) {
          seekingUntilRef.current = performance.now() + 400;
          try {
            video.currentTime = clamp(time, 0, Math.max(0, video.duration || durationRef.current));
          } catch {
            // Metadata may not be ready yet; the next tick retries.
          }
        }
      } else {
        if (!video.paused) video.pause();
        // Hold the last kept frame, not the exact end timestamp, so the preview
        // keeps showing a picture while a later layer video plays.
        const hold = continuous
          ? time
          : time >= mainEnd - 0.001
            ? Math.max(0, Math.min(mainEnd, (video.duration || mainEnd) - 0.04))
            : time;
        if (Math.abs(video.currentTime - hold) > 0.3) {
          seekingUntilRef.current = performance.now() + 400;
          try {
            video.currentTime = clamp(hold, 0, Math.max(0, video.duration || durationRef.current));
          } catch {
            // Metadata may not be ready yet; the next tick retries.
          }
        }
      }
    }

    // Layer media follows the same clock. After the main video's last kept
    // frame the player keeps advancing so clips placed after it still play.
    // During a cut preview the main footage is shown alone so the removed
    // section is easy to review.
    const layerPlayable = !continuous && (isTimeKept(keptList, time) || time >= mainEnd - 0.001);
    for (const layer of layersRef.current) {
      for (const clip of layer.clips) {
        if (clip.kind === 'image') continue;
        const element = mediaRefs.current.get(clip.id);
        if (!element) continue;

        element.volume = mutedRef.current ? 0 : clamp(layer.volume * clip.volume, 0, 1);
        const inside = layerPlayable && clipIsActive(clip, time);
        if (!inside) {
          if (!element.paused) element.pause();
          continue;
        }

        const desired = clip.offset + (time - clip.start);
        const maxMedia = Math.max(0, (clip.mediaDuration || element.duration || 0) - 0.05);
        const target = clamp(desired, 0, maxMedia);
        if (Math.abs(element.currentTime - target) > 0.25) {
          try {
            element.currentTime = target;
          } catch {
            // Seeking before metadata is ready is harmless; the next tick retries.
          }
        }
        if (isPlaying) {
          if (element.paused) element.play().catch(() => undefined);
        } else if (!element.paused) {
          element.pause();
        }
      }
    }
  }, []);

  const finishPlayback = useCallback(() => {
    const end = rangeRef.current?.end ?? playbackEndRef.current;
    rangeRef.current = null;
    setRangeActive(false);
    setRangeLabel('');
    if (shortActiveRef.current) {
      setShortMode(false);
      onShortPreviewEnd?.(rangeLabel);
    }
    playingRef.current = false;
    timeRef.current = end;
    setPlaying(false);
    setCurrentTime(end);
    syncMedia(end, false);
  }, [syncMedia, setShortMode, onShortPreviewEnd, rangeLabel]);

  const seekTo = useCallback((time: number) => {
    if (!keepsRef.current.length) return;
    rangeRef.current = null;
    setRangeActive(false);
    setRangeLabel('');
    setShortMode(false);
    const end = playbackEndRef.current;
    let target = clamp(time, 0, Math.max(0, end));
    if (target < baseEndRef.current - 0.001) {
      target = snapToKeep(keepsRef.current, target, durationRef.current);
    }
    timeRef.current = target;
    lastFrameRef.current = performance.now();
    lastUiUpdateRef.current = 0;
    setCurrentTime(target);
    syncMedia(target, playingRef.current);
  }, [syncMedia, setShortMode]);

  const tick = useCallback((now: number) => {
    if (!playingRef.current) return;
    const list = keepsRef.current;
    if (!list.length) {
      finishPlayback();
      return;
    }

    const elapsed = lastFrameRef.current ? (now - lastFrameRef.current) / 1000 : 0;
    lastFrameRef.current = now;
    const step = Math.min(0.25, Math.max(0, elapsed));
    const range = rangeRef.current;

    if (range) {
      let time = timeRef.current + step;
      if (time >= range.end - 0.001) {
        time = range.end;
        rangeRef.current = null;
        setRangeActive(false);
        if (shortActiveRef.current) {
          setShortMode(false);
          onShortPreviewEnd?.(rangeLabel);
        }
        playingRef.current = false;
        setPlaying(false);
        setCurrentTime(time);
        timeRef.current = time;
        syncMedia(time, false);
        return;
      }
      timeRef.current = time;
      syncMedia(time, true);
      if (now - lastUiUpdateRef.current > 50) {
        lastUiUpdateRef.current = now;
        setCurrentTime(time);
      }
      return;
    }

    const end = playbackEndRef.current;
    const mainEnd = baseEndRef.current;
    let time = timeRef.current + step;

    if (time < mainEnd - 0.001 && !isTimeKept(list, time)) {
      time = snapToKeep(list, time, durationRef.current);
    }

    if (time >= end) {
      if (loopRef.current) {
        // Render playback keeps showing the finished edit until the export ends.
        time = list[0][0];
        lastFrameRef.current = now;
        timeRef.current = time;
        syncMedia(time, true);
        setCurrentTime(time);
        return;
      }
      finishPlayback();
      return;
    }

    timeRef.current = time;
    syncMedia(time, true);

    if (now - lastUiUpdateRef.current > 50) {
      lastUiUpdateRef.current = now;
      setCurrentTime(time);
    }
  }, [finishPlayback, syncMedia, setShortMode, onShortPreviewEnd, rangeLabel]);

  useEffect(() => {
    if (!playing) return;
    playingRef.current = true;
    lastFrameRef.current = performance.now();
    let frame = 0;
    const loop = (now: number) => {
      tick(now);
      if (playingRef.current) frame = requestAnimationFrame(loop);
    };
    frame = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(frame);
  }, [playing, tick]);

  const startPlayback = useCallback(() => {
    if (!keepsRef.current.length) return;
    rangeRef.current = null;
    setRangeActive(false);
    setRangeLabel('');
    setShortMode(false);
    let time = timeRef.current;
    const end = playbackEndRef.current;
    if (time >= end - 0.01 || time <= 0.001) time = keepsRef.current[0][0];
    if (time < baseEndRef.current - 0.001 && !isTimeKept(keepsRef.current, time)) {
      time = snapToKeep(keepsRef.current, time, durationRef.current);
    }
    timeRef.current = time;
    setCurrentTime(time);
    playingRef.current = true;
    lastFrameRef.current = performance.now();
    setPlaying(true);
    syncMedia(time, true);
  }, [syncMedia, setShortMode]);

  const pausePlayback = useCallback(() => {
    // Pausing a Short keeps its vertical frame on screen. Any other pause
    // returns the preview to the normal horizontal editor monitor.
    if (!shortActiveRef.current) {
      rangeRef.current = null;
      setRangeActive(false);
      setRangeLabel('');
    }
    playingRef.current = false;
    setPlaying(false);
    syncMedia(timeRef.current, false);
  }, [syncMedia]);

  const playRange = useCallback((start: number, end: number, label = 'Removed part', options: PreviewRangeOptions = {}) => {
    if (!keepsRef.current.length) return;
    const max = durationRef.current || end;
    const from = clamp(start, 0, Math.max(0, max - 0.05));
    const to = clamp(end, from + 0.05, max);
    if (to - from < 0.05) return;
    rangeRef.current = { start: from, end: to };
    setRangeActive(true);
    setRangeLabel(label);
    setShortMode(Boolean(options.short));
    timeRef.current = from;
    lastFrameRef.current = performance.now();
    lastUiUpdateRef.current = 0;
    setCurrentTime(from);
    playingRef.current = true;
    setPlaying(true);
    syncMedia(from, true);
  }, [syncMedia, setShortMode]);

  // Keep the preview inside a kept range when regions are toggled or trimmed.
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !ready) return;

    if (!keeps.length) {
      pausePlayback();
      return;
    }

    if (rangeRef.current) return;

    if (timeRef.current < baseEndRef.current - 0.001 && !isTimeKept(keeps, timeRef.current)) {
      seekTo(snapToKeep(keeps, timeRef.current, durationRef.current));
    }
  }, [keeps, ready, seekTo, pausePlayback]);

  useEffect(() => {
    mutedRef.current = muted;
    const video = videoRef.current;
    if (video && ready) {
      video.muted = muted;
      syncMedia(timeRef.current, playingRef.current);
    }
  }, [muted, ready, syncMedia]);

  useEffect(() => {
    if (!ready) return;
    if (rangeRef.current) return;
    if (timeRef.current > playbackEndRef.current + 0.01) {
      seekTo(playbackEndRef.current);
      return;
    }
    syncMedia(timeRef.current, playingRef.current);
  }, [layers, keeps, ready, syncMedia, seekTo]);

  function handleLoadedMetadata() {
    const video = videoRef.current;
    if (!video) return;
    setReady(true);
    setError('');
    setMuted(video.muted);
    mutedRef.current = video.muted;
    setSourceSize({ width: video.videoWidth || 0, height: video.videoHeight || 0 });

    // A Short can be previewed before metadata arrives. In that case keep the
    // active 9:16 range instead of resetting to the normal edit playback.
    if (rangeRef.current) {
      const from = rangeRef.current.start;
      timeRef.current = from;
      seekingUntilRef.current = performance.now() + 500;
      video.currentTime = from;
      setCurrentTime(from);
      playingRef.current = true;
      lastFrameRef.current = performance.now();
      setPlaying(true);
      syncMedia(from, true);
      return;
    }
    setShortMode(false);

    const first = keepsRef.current[0]?.[0] ?? 0;
    timeRef.current = first;
    seekingUntilRef.current = performance.now() + 500;
    video.currentTime = first;
    setCurrentTime(first);

    if (keepsRef.current.length) {
      playingRef.current = true;
      lastFrameRef.current = performance.now();
      setPlaying(true);
    }
  }

  function handleSeeking() {
    const video = videoRef.current;
    if (!video || performance.now() < seekingUntilRef.current) return;
    if (!keepsRef.current.length) return;
    if (rangeRef.current) return;

    const time = video.currentTime;
    if (Math.abs(time - timeRef.current) < 0.2) return;

    let target = time;
    if (target < baseEndRef.current - 0.001 && !isTimeKept(keepsRef.current, target)) {
      target = snapToKeep(keepsRef.current, target, durationRef.current);
    }
    timeRef.current = target;
    setCurrentTime(target);
    syncMedia(target, playingRef.current);
  }

  function togglePlay() {
    if (playingRef.current) pausePlayback();
    else startPlayback();
  }

  useImperativeHandle(ref, () => ({
    getTime: () => timeRef.current,
    seekTo: (time: number) => seekTo(time),
    play: startPlayback,
    pause: pausePlayback,
    playRange
  }), [seekTo, startPlayback, pausePlayback, playRange]);

  function timeFromElement(event: ReactPointerEvent<HTMLElement>, end = layoutEndRef.current): number {
    const lane = (event.currentTarget as HTMLElement).closest('.track-lane') as HTMLElement | null;
    const rect = (lane ?? timelineRef.current)?.getBoundingClientRect();
    if (!rect) return 0;
    const ratio = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
    return ratio * end;
  }

  function handlePointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (dragRef.current) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    laneDraggingRef.current = true;
    seekTo(timeFromElement(event));
  }

  function handlePointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    if (!laneDraggingRef.current) return;
    seekTo(timeFromElement(event));
  }

  function handlePointerUp(event: ReactPointerEvent<HTMLDivElement>) {
    laneDraggingRef.current = false;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }

  function startHandleDrag(event: ReactPointerEvent<HTMLDivElement>, index: number, edge: Edge) {
    event.preventDefault();
    event.stopPropagation();
    dragRef.current = { kind: 'region', index, edge };
    laneDraggingRef.current = false;
    event.currentTarget.setPointerCapture(event.pointerId);

    const region = regions[index];
    if (region) seekTo(edge === 'start' ? region.start : region.end - 0.05);
  }

  function startEdgeDrag(event: ReactPointerEvent<HTMLDivElement>, edge: Edge) {
    event.preventDefault();
    event.stopPropagation();
    dragRef.current = { kind: 'edge', edge };
    laneDraggingRef.current = false;
    event.currentTarget.setPointerCapture(event.pointerId);
    seekTo(edge === 'start' ? clipInClamped : Math.max(0, clipOutClamped - 0.05));
  }

  function moveHandleDrag(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag) return;
    event.preventDefault();
    event.stopPropagation();

    if (drag.kind === 'region') {
      onUpdateRegion(drag.index, { [drag.edge]: timeFromElement(event) });
    } else if (drag.kind === 'edge') {
      onTrimEdge(drag.edge, timeFromElement(event));
    }
  }

  function endHandleDrag(event: ReactPointerEvent<HTMLDivElement>) {
    if (!dragRef.current) return;
    event.preventDefault();
    event.stopPropagation();
    dragRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }

  function startClipTrim(event: ReactPointerEvent<HTMLDivElement>, layerId: string, clip: AudioClip, edge: Edge) {
    event.preventDefault();
    event.stopPropagation();
    dragRef.current = {
      kind: 'clip-trim',
      layerId,
      clipId: clip.id,
      edge,
      originStart: clip.start,
      originEnd: clip.end,
      originOffset: clip.offset,
      mediaDuration: clip.mediaDuration,
      timelineDuration: layoutEndRef.current
    };
    laneDraggingRef.current = false;
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function startClipMove(event: ReactPointerEvent<HTMLDivElement>, layerId: string, clip: AudioClip) {
    event.preventDefault();
    event.stopPropagation();
    dragRef.current = {
      kind: 'clip-move',
      layerId,
      clipId: clip.id,
      originStart: clip.start,
      length: Math.max(0, clip.end - clip.start),
      grabTime: timeFromElement(event),
      timelineDuration: layoutEndRef.current
    };
    laneDraggingRef.current = false;
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function moveClipDrag(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag || (drag.kind !== 'clip-trim' && drag.kind !== 'clip-move')) return;
    event.preventDefault();
    event.stopPropagation();

    // Freeze the lane length for the whole drag. Trimming or moving the clip
    // that defines the timeline end would otherwise shrink the lane under the
    // pointer and make the drag run away.
    const time = timeFromElement(event, drag.timelineDuration);

    if (drag.kind === 'clip-move') {
      const start = clamp(drag.originStart + (time - drag.grabTime), 0, Math.max(0, drag.timelineDuration - drag.length));
      onUpdateClip(drag.layerId, drag.clipId, { start, end: start + drag.length });
      return;
    }

    if (drag.edge === 'start') {
      const minStart = Math.max(0, drag.originStart - drag.originOffset);
      const start = clamp(time, minStart, drag.originEnd - 0.15);
      onUpdateClip(drag.layerId, drag.clipId, {
        start,
        offset: drag.originOffset + (start - drag.originStart)
      });
    } else {
      const maxEnd = drag.originStart + Math.max(0.15, drag.mediaDuration - drag.originOffset);
      const end = clamp(time, drag.originStart + 0.15, maxEnd);
      onUpdateClip(drag.layerId, drag.clipId, { end });
    }
  }

  function endClipDrag(event: ReactPointerEvent<HTMLDivElement>) {
    if (!dragRef.current) return;
    event.preventDefault();
    event.stopPropagation();
    dragRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }

  const playheadPercent = Math.min(100, Math.max(0, (currentTime / layoutDuration) * 100));
  const leftTrimPercent = Math.min(100, Math.max(0, (clipInClamped / layoutDuration) * 100));
  const rightTrimPercent = Math.min(100, Math.max(0, (clipOutClamped / layoutDuration) * 100));
  const layerPlayableNow = isTimeKept(keeps, currentTime) || currentTime >= baseEnd - 0.001;

  // The topmost active visual layer (video or image) takes over the whole
  // preview frame. This is what makes a second video or a still image play
  // full-screen after the current ending. During a cut preview the main
  // footage is shown alone.
  const activeFullScreen = useMemo(() => {
    if (!keeps.length || !layerPlayableNow || rangeActive) return null;
    for (let layerIndex = layers.length - 1; layerIndex >= 0; layerIndex -= 1) {
      const layer = layers[layerIndex];
      for (let clipIndex = layer.clips.length - 1; clipIndex >= 0; clipIndex -= 1) {
        const clip = layer.clips[clipIndex];
        if ((clip.kind === 'video' || clip.kind === 'image') && clipIsActive(clip, currentTime)) return clip;
      }
    }
    return null;
  }, [layers, currentTime, keeps.length, layerPlayableNow, rangeActive]);

  // Captions are timed to the edited output, so the preview clock (source time
  // inside the main video, extension time after it) is mapped first.
  const activeCaption = useMemo(() => {
    if (!captions.length || rangeActive) return null;
    const outputTime = outputTimeForPlayback(keeps, currentTime);
    return outputTime == null ? null : activeCueAt(captions, outputTime);
  }, [captions, currentTime, keeps, rangeActive]);

  // A planned 9:16 crop usually keeps the full source height. Positioning the
  // cover image at the crop centre shows the same moment the renderer will use
  // while the normal editor monitor remains a 16:9 frame.
  const shortVideoStyle = useMemo<CSSProperties | undefined>(() => {
    if (!shortActive || !shortCrop || shortCrop.w < 2 || shortCrop.h < 2 ||
        !sourceSize.width || !sourceSize.height) return undefined;
    const centreX = (shortCrop.x + shortCrop.w / 2) / sourceSize.width;
    const centreY = (shortCrop.y + shortCrop.h / 2) / sourceSize.height;
    return {
      objectFit: 'cover',
      objectPosition: `${clamp(centreX * 100, 0, 100)}% ${clamp(centreY * 100, 0, 100)}%`
    };
  }, [shortActive, shortCrop, sourceSize]);

  return (
    <div className="player">
      <div className={`player-stage ${shortActive ? 'is-short' : ''}`}>
        <video
          key={src}
          ref={videoRef}
          src={src}
          className={`player-video ${activeFullScreen ? 'is-covered' : ''} ${shortActive ? 'is-short' : ''}`}
          style={shortVideoStyle}
          preload="auto"
          playsInline
          onLoadedMetadata={handleLoadedMetadata}
          onSeeking={handleSeeking}
          onSeeked={() => syncMedia(timeRef.current, playingRef.current)}
          onError={() => setError('This video could not be previewed. It will still render correctly.')}
          onClick={togglePlay}
        />
        <div className="layer-overlays" aria-hidden="true">
          {layers.flatMap(layer =>
            layer.clips.map(clip => {
              if (clip.kind === 'audio') return null;
              const fullFrame = activeFullScreen?.id === clip.id;
              const visible = fullFrame;
              if (clip.kind === 'image') {
                return (
                  <img
                    key={clip.id}
                    className={`layer-overlay-media is-full-frame ${visible ? 'is-visible' : ''}`}
                    src={resolveMediaUrl(clip.path)}
                    alt={clip.name}
                  />
                );
              }
              return (
                <video
                  key={clip.id}
                  ref={element => {
                    if (element) mediaRefs.current.set(clip.id, element);
                    else mediaRefs.current.delete(clip.id);
                  }}
                  className={`layer-overlay-media is-full-frame ${visible ? 'is-visible' : ''}`}
                  src={resolveMediaUrl(clip.path)}
                  preload="auto"
                  playsInline
                />
              );
            })
          )}
        </div>
        <div className={`player-badge ${rangeActive ? 'is-range' : renderPlayback ? 'is-render' : ''}`}>
          {shortActive
            ? `Short preview${rangeLabel ? ` · ${rangeLabel}` : ''} · 9:16`
            : rangeActive
              ? `Removed part preview${rangeLabel ? ` · ${rangeLabel}` : ''}`
              : renderPlayback
                ? 'Edited video · rendering'
                : 'Auto-trim preview'}
        </div>
        {activeCaption && <div className="player-caption">{activeCaption.text}</div>}
        {!keeps.length && <div className="player-overlay">Every section is set to REMOVE. Keep at least one section to preview.</div>}
        {error && <div className="player-overlay">{error}</div>}
      </div>

      <div className="audio-mix" aria-hidden="true">
        {layers.flatMap(layer =>
          layer.clips.filter(clip => clip.kind === 'audio').map(clip => (
            <audio
              key={clip.id}
              ref={element => {
                if (element) mediaRefs.current.set(clip.id, element);
                else mediaRefs.current.delete(clip.id);
              }}
              src={resolveMediaUrl(clip.path)}
              preload="auto"
            />
          ))
        )}
      </div>

      <div className="player-controls">
        <button className="btn player-btn" onClick={togglePlay} disabled={!keeps.length} title="Play / pause">
          {playing ? '❚❚' : '▶'}
        </button>
        <button className="btn player-btn" onClick={() => setMuted(value => !value)} title="Mute / unmute">
          {muted ? '🔇' : '🔊'}
        </button>
        <span className="time">{formatTime(currentTime)} / {formatTime(layoutDuration)}</span>
        {shortActive
          ? <span className="time time-output">Vertical short preview</span>
          : rangeActive
            ? <span className="time time-output">Previewing removed part</span>
            : <span className="time time-output">Output {formatTime(outputDuration)}</span>}
      </div>

      <div className="timeline-editor">
        <div className="track-row">
          <div className="track-head">
            <span className="track-title">Video</span>
            <span className="track-sub">source + cuts</span>
          </div>
          <div
            className="trim-track track-lane"
            ref={timelineRef}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            title="Click or drag to seek. Drag the white clip edges to trim the start or end."
          >
            {keeps.map(([start, end], index) => (
              <div
                key={`keep-${index}`}
                className="seg-keep"
                style={{ left: `${(start / layoutDuration) * 100}%`, width: `${((end - start) / layoutDuration) * 100}%` }}
              />
            ))}
            {clipInClamped > 0.01 && (
              <div className="clip-trimmed clip-trimmed-left" style={{ width: `${leftTrimPercent}%` }} title={`Trimmed from the start: ${formatTime(clipInClamped)}`} />
            )}
            {clipOutClamped < sourceDuration - 0.01 && (
              <div
                className="clip-trimmed clip-trimmed-right"
                style={{ left: `${rightTrimPercent}%`, width: `${Math.max(0, 100 - rightTrimPercent)}%` }}
                title={`Trimmed from the end: ${formatTime(clipOutClamped)}`}
              />
            )}
            {marks.map((mark, index) => (
              <div
                key={mark.id}
                className="timeline-mark"
                style={{ left: `${clamp((mark.time / layoutDuration) * 100, 0, 100)}%` }}
                title={`Mark ${index + 1} · ${formatTime(mark.time)}`}
              />
            ))}
            {regions.map((region, index) => {
              const kept = excluded.has(index);
              return (
                <div
                  key={`region-${index}`}
                  className={`seg-region ${kept ? 'seg-region-kept' : 'seg-remove'}`}
                  title={`${formatTime(region.start)} → ${formatTime(region.end)} · ${region.reason}`}
                  style={{
                    left: `${(region.start / layoutDuration) * 100}%`,
                    width: `${((region.end - region.start) / layoutDuration) * 100}%`
                  }}
                >
                  {kept && <span className="seg-restored-tag">kept</span>}
                  {!kept && (
                    <>
                      <div
                        className="trim-handle trim-handle-start"
                        title={`Trim start · ${formatTime(region.start)}`}
                        onPointerDown={event => startHandleDrag(event, index, 'start')}
                        onPointerMove={moveHandleDrag}
                        onPointerUp={endHandleDrag}
                        onPointerCancel={endHandleDrag}
                      />
                      <div
                        className="trim-handle trim-handle-end"
                        title={`Trim end · ${formatTime(region.end)}`}
                        onPointerDown={event => startHandleDrag(event, index, 'end')}
                        onPointerMove={moveHandleDrag}
                        onPointerUp={endHandleDrag}
                        onPointerCancel={endHandleDrag}
                      />
                    </>
                  )}
                </div>
              );
            })}
            <div
              className="clip-edge clip-edge-start"
              style={{ left: `${leftTrimPercent}%` }}
              title={`Drag to trim the clip start · ${formatTime(clipInClamped)}`}
              onPointerDown={event => startEdgeDrag(event, 'start')}
              onPointerMove={moveHandleDrag}
              onPointerUp={endHandleDrag}
              onPointerCancel={endHandleDrag}
            />
            <div
              className="clip-edge clip-edge-end"
              style={{ left: `${rightTrimPercent}%` }}
              title={`Drag to trim the clip end · ${formatTime(clipOutClamped)}`}
              onPointerDown={event => startEdgeDrag(event, 'end')}
              onPointerMove={moveHandleDrag}
              onPointerUp={endHandleDrag}
              onPointerCancel={endHandleDrag}
            />
            <div className="playhead" style={{ left: `${playheadPercent}%` }} />
          </div>
        </div>

        {layers.map(layer => (
          <div className="track-row layer-row" key={layer.id}>
            <div className="track-head layer-head">
              <div className="layer-title-row">
                <span className="track-title">{layer.name}</span>
                <button
                  className="icon-btn danger"
                  onClick={() => onRemoveLayer(layer.id)}
                  title={`Remove ${layer.name}`}
                  aria-label={`Remove ${layer.name}`}
                >
                  ✕
                </button>
              </div>
              <span className="track-sub">
                {layer.clips.length
                  ? Array.from(new Set(layer.clips.map(clip => clip.kind))).join(' + ')
                  : 'empty layer'}
              </span>
              <div className="layer-tools">
                <button
                  className={`icon-btn ${layer.muted ? 'on' : ''}`}
                  onClick={() => onUpdateLayer(layer.id, { muted: !layer.muted })}
                  title={layer.muted ? 'Unmute layer' : 'Mute layer'}
                  aria-label={layer.muted ? 'Unmute layer' : 'Mute layer'}
                >
                  {layer.muted ? '🔇' : '🔊'}
                </button>
                <input
                  className="vol"
                  type="range"
                  min={0}
                  max={1.5}
                  step={0.05}
                  value={layer.volume}
                  onChange={event => onUpdateLayer(layer.id, { volume: Number(event.target.value) })}
                  title={`Volume ${Math.round(layer.volume * 100)}%`}
                  aria-label={`${layer.name} volume`}
                />
              </div>
              <button className="btn tiny" onClick={() => onAddClip(layer.id)} title={`Add media to ${layer.name}`}>
                + Media
              </button>
            </div>
            <div
              className="track-lane layer-lane"
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
              onDragOver={event => {
                event.preventDefault();
                event.dataTransfer.dropEffect = 'copy';
              }}
              onDrop={event => {
                event.preventDefault();
                event.stopPropagation();
                const file = event.dataTransfer.files[0];
                if (file) onDropClip(layer.id, file);
              }}
              title="Click or drag to seek. Drop audio, video or an image here. Drag a clip to move it, or its edges to trim it."
            >
              {!layer.clips.length && <div className="layer-empty">Drop audio, video or an image here</div>}
              {layer.clips.map(clip => {
                const active = clipIsActive(clip, currentTime);
                return (
                  <div
                    key={clip.id}
                    className={`audio-clip clip-kind-${clip.kind} ${active ? 'audio-clip-active' : ''} ${layer.muted ? 'audio-clip-muted' : ''}`}
                    style={{
                      left: `${clamp((clip.start / layoutDuration) * 100, 0, 100)}%`,
                      width: `${clamp(((clip.end - clip.start) / layoutDuration) * 100, 0.4, 100)}%`
                    }}
                    title={`${clip.name} · ${formatTime(clip.start)} → ${formatTime(clip.end)}`}
                    onPointerDown={event => startClipMove(event, layer.id, clip)}
                    onPointerMove={moveClipDrag}
                    onPointerUp={endClipDrag}
                    onPointerCancel={endClipDrag}
                  >
                    <span className="clip-kind-tag">{clip.kind === 'image' ? 'IMG' : clip.kind === 'video' ? 'VID' : 'AUD'}</span>
                    <span className="audio-clip-name">{clip.name}</span>
                    <div
                      className="clip-handle clip-handle-start"
                      title={`Trim ${clip.name} start`}
                      onPointerDown={event => startClipTrim(event, layer.id, clip, 'start')}
                      onPointerMove={moveClipDrag}
                      onPointerUp={endClipDrag}
                      onPointerCancel={endClipDrag}
                    />
                    <div
                      className="clip-handle clip-handle-end"
                      title={`Trim ${clip.name} end`}
                      onPointerDown={event => startClipTrim(event, layer.id, clip, 'end')}
                      onPointerMove={moveClipDrag}
                      onPointerUp={endClipDrag}
                      onPointerCancel={endClipDrag}
                    />
                    <button
                      className="clip-remove"
                      title={`Remove ${clip.name}`}
                      aria-label={`Remove ${clip.name}`}
                      onPointerDown={event => event.stopPropagation()}
                      onClick={event => {
                        event.stopPropagation();
                        onRemoveClip(layer.id, clip.id);
                      }}
                    >
                      ×
                    </button>
                  </div>
                );
              })}
              <div className="playhead" style={{ left: `${playheadPercent}%` }} />
            </div>
          </div>
        ))}

        <div className="timeline-labels">
          <span>0:00</span>
          <span className="timeline-legend">
            <i className="legend-keep" /> kept
            <i className="legend-remove" /> removed
            <i className="legend-mark" /> mark
            <i className="legend-handle" /> drag to trim
            <i className="legend-audio" /> layer
          </span>
          <span>{formatTime(layoutDuration)}</span>
          <span className="timeline-actions">
            <button className="btn tiny add-mark-btn" onClick={onAddMark} title="Add a red mark at the white playhead">
              + Add mark
            </button>
            <button className="btn tiny" onClick={onAddLayer} title="Add another timeline layer">
              + Add layer
            </button>
          </span>
        </div>
      </div>
    </div>
  );
});
