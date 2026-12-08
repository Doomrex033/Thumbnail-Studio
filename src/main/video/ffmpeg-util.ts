import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import ffmpegStatic from 'ffmpeg-static';
import { unpackedBinary } from '../util/binary';
import type { RenderOptions } from '../../shared/types';

const execFileAsync = promisify(execFile);
let aacMfSupport: Promise<boolean> | undefined;

export function ffmpegBinary(): string {
  return unpackedBinary(ffmpegStatic as string);
}

export function qualityToCrf(quality: RenderOptions['quality']): number {
  return quality === 'high' ? 18 : quality === 'fast' ? 28 : 23;
}

export function supportsAacMf(binary: string = ffmpegBinary()): Promise<boolean> {
  aacMfSupport ??= execFileAsync(binary, [
    '-hide_banner', '-v', 'error',
    '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo', '-t', '0.1',
    '-c:a', 'aac_mf', '-f', 'null', '-'
  ]).then(() => true).catch(() => false);
  return aacMfSupport;
}

export function killProcessTree(pid: number | undefined): void {
  if (!pid) return;
  try {
    if (process.platform === 'win32') {
      execFile('taskkill', ['/PID', String(pid), '/T', '/F'], () => undefined);
    } else {
      process.kill(pid, 'SIGKILL');
    }
  } catch {
    // best effort
  }
}
