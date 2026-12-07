/** Local report emails: build an unsent MIME draft with the user's media attached. */
import path from 'node:path';

export const REPORT_ATTACHMENT_MAX_BYTES = 50 * 1024 * 1024;
export const REPORT_EMAIL = 'het54595@gmail.com';

const IMAGE_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.avif': 'image/avif'
};

const VIDEO_TYPES: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/x-m4v',
  '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska',
  '.webm': 'video/webm',
  '.avi': 'video/x-msvideo'
};

export function reportMediaType(filePath: string): { kind: 'image' | 'video'; mime: string } | null {
  const extension = path.extname(filePath).toLowerCase();
  if (IMAGE_TYPES[extension]) return { kind: 'image', mime: IMAGE_TYPES[extension] };
  if (VIDEO_TYPES[extension]) return { kind: 'video', mime: VIDEO_TYPES[extension] };
  return null;
}

function wrapBase64(value: string): string {
  return value.match(/.{1,76}/g)?.join('\r\n') ?? '';
}

function headerValue(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

function attachmentNameHeader(name: string): { plain: string; encoded: string } {
  const plain = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return { plain, encoded: encodeURIComponent(name).replace(/'/g, '%27') };
}

export function buildReportEml(input: {
  to: string;
  subject: string;
  body: string;
  attachment?: { name: string; mime: string; data: Buffer } | null;
}): string {
  const boundary = `----ThumbnailStudioReport_${Date.now()}_${Math.random().toString(36).slice(2)}`;
  const lines = [
    `To: ${headerValue(input.to)}`,
    `Subject: ${headerValue(input.subject)}`,
    `Date: ${new Date().toUTCString()}`,
    'MIME-Version: 1.0',
    'X-Unsent: 1',
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset="utf-8"',
    'Content-Transfer-Encoding: base64',
    '',
    wrapBase64(Buffer.from(input.body, 'utf8').toString('base64'))
  ];

  if (input.attachment) {
    const names = attachmentNameHeader(input.attachment.name);
    lines.push(
      `--${boundary}`,
      `Content-Type: ${input.attachment.mime}; name="${names.plain}"; name*=UTF-8''${names.encoded}`,
      `Content-Disposition: attachment; filename="${names.plain}"; filename*=UTF-8''${names.encoded}`,
      'Content-Transfer-Encoding: base64',
      '',
      wrapBase64(input.attachment.data.toString('base64'))
    );
  }

  lines.push(`--${boundary}--`, '');
  return lines.join('\r\n');
}
