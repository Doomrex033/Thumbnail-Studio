import type { CropRect } from './types';

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function planCrop(
  sourceW: number,
  sourceH: number,
  targetW: number,
  targetH: number,
  focusX = 0.5,
  focusY = 0.42
): CropRect {
  const targetAspect = targetW / targetH;
  const sourceAspect = sourceW / sourceH;
  let w = sourceW;
  let h = sourceH;
  if (sourceAspect > targetAspect) {
    h = sourceH;
    w = Math.round(sourceH * targetAspect);
  } else {
    w = sourceW;
    h = Math.round(sourceW / targetAspect);
  }
  w = Math.min(sourceW, Math.max(2, w));
  h = Math.min(sourceH, Math.max(2, h));
  // ffmpeg crop prefers even sizes
  if (w % 2 !== 0) w -= 1;
  if (h % 2 !== 0) h -= 1;
  const maxX = Math.max(0, sourceW - w);
  const maxY = Math.max(0, sourceH - h);
  const x = Math.round(clamp(focusX * sourceW - w / 2, 0, maxX));
  const y = Math.round(clamp(focusY * sourceH - h / 2, 0, maxY));
  return { x, y, w, h };
}

export interface FaceBox {
  x: number;
  y: number;
  w: number;
  h: number;
  score: number;
  landmarks?: Array<{ x: number; y: number }>;
}

export interface FaceSample {
  time?: number;
  faces: FaceBox[];
}

export function planFaceCrop(
  sourceW: number,
  sourceH: number,
  targetW: number,
  targetH: number,
  samples: FaceSample[],
  fallbackFocusX = 0.5,
  fallbackFocusY = 0.42
): { crop: CropRect; faceCount: number; confidence: number } {
  const base = planCrop(sourceW, sourceH, targetW, targetH, fallbackFocusX, fallbackFocusY);
  const cropW = base.w;
  const cropH = base.h;
  const faces = samples.flatMap(s => s.faces).filter(f => f.score > 0.3 && f.w > 0 && f.h > 0);
  if (!faces.length) {
    return { crop: base, faceCount: 0, confidence: 0 };
  }

  // Pick the dominant face cluster by weighted score*area.
  const weighted = faces.map(face => {
    const area = face.w * face.h;
    const frameArea = Math.max(1, sourceW * sourceH);
    return { face, weight: face.score * Math.sqrt(area / frameArea), cx: face.x + face.w / 2, cy: face.y + face.h / 2 };
  });

  // Slide a window across X and score coverage.
  const step = Math.max(2, Math.round(cropW / 40));
  let bestX = base.x;
  let bestScore = -1;
  for (let x = 0; x <= Math.max(0, sourceW - cropW); x += step) {
    let score = 0;
    for (const item of weighted) {
      const inside = item.cx >= x && item.cx <= x + cropW;
      if (!inside) continue;
      // Penalize faces that are clipped by crop edges.
      const leftClip = Math.max(0, x - item.face.x);
      const rightClip = Math.max(0, (item.face.x + item.face.w) - (x + cropW));
      const clipped = (leftClip + rightClip) / Math.max(1, item.face.w);
      score += item.weight * (1 - clamp(clipped, 0, 1));
    }
    // small center bias for ties
    const centerBias = 1 - Math.abs((x + cropW / 2) - sourceW / 2) / Math.max(1, sourceW);
    const total = score + centerBias * 0.01;
    if (total > bestScore) {
      bestScore = total;
      bestX = x;
    }
  }

  // Confidence: faces spread wider than crop means ambiguous.
  const centers = weighted.map(f => f.cx).sort((a, b) => a - b);
  const spread = centers.length ? (centers[centers.length - 1] - centers[0]) : 0;
  const confidence = spread > cropW * 0.9 ? 0.35 : clamp(bestScore / Math.max(0.2, weighted.length * 0.35), 0, 1);

  // Focus Y from weighted face center, but keep conservative.
  const totalWeight = weighted.reduce((s, f) => s + f.weight, 0) || 1;
  const focusY = clamp(weighted.reduce((s, f) => s + f.cy * f.weight, 0) / totalWeight / Math.max(1, sourceH), 0.2, 0.65);
  const focusX = clamp((bestX + cropW / 2) / Math.max(1, sourceW), 0, 1);
  const crop = planCrop(sourceW, sourceH, targetW, targetH, focusX, spread > cropW * 0.9 ? fallbackFocusY : focusY);
  return { crop, faceCount: faces.length, confidence };
}
