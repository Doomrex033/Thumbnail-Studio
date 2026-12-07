/**
 * ffmpeg/ffprobe ship inside node_modules. When the app is packaged with asar,
 * binaries cannot be executed from inside the archive, so point at the
 * unpacked copy instead.
 */
export function unpackedBinary(binaryPath: string): string {
  return binaryPath.includes('app.asar')
    ? binaryPath.replace('app.asar', 'app.asar.unpacked')
    : binaryPath;
}
