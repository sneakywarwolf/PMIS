import { createHash } from 'crypto';
import * as path from 'path';

// Object keys contain user-supplied file names. Each "/" segment is turned into a name that is valid on Windows and Linux and
// cannot leave the storage folder. "%" is itself encoded, so two different keys never map to the same file.
export function safeSegment(segment: string): string {
  const hex = (c: string) => Array.from(Buffer.from(c, 'utf8'), (b) => `%${b.toString(16).padStart(2, '0')}`).join('');
  let name = segment.replace(/[^A-Za-z0-9 ._()\[\]-]/gu, hex);
  name = name.replace(/[. ]+$/, (tail) => Array.from(tail, hex).join(''));
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name)) name = hex(name[0]) + name.slice(1);
  if (name.length > 120) name = `${name.slice(0, 80)}~${createHash('sha256').update(segment).digest('hex').slice(0, 32)}`;
  return name;
}

export function objectPath(root: string, objectName: string): string {
  const parts = objectName.split('/').filter(Boolean).map(safeSegment);
  if (parts.length === 0) throw new Error('Empty storage key');
  return path.join(root, ...parts);
}
