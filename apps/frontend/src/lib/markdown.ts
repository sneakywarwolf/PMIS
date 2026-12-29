/**
 * The little Markdown that release notes and the change log use, turned into data. Nothing here produces HTML: the text
 * comes from GitHub, so anything not recognised (tags included) stays ordinary text.
 */
export type Inline = { text: string; bold?: boolean; italic?: boolean; code?: boolean; href?: string };
export type Block =
  | { type: 'heading'; level: number; content: Inline[] }
  | { type: 'item'; depth: number; content: Inline[] }
  | { type: 'paragraph'; content: Inline[] }
  | { type: 'code'; text: string };

// `code` first, so that stars inside it stay as they are. Only https links are made into links.
const INLINE = /`([^`]+)`|\*\*(.+?)\*\*|\*([^*\s](?:[^*]*[^*\s])?)\*|\[([^\]]+)\]\((https:\/\/[^)\s]+)\)/;

export function inline(text: string, style: Omit<Inline, 'text'> = {}): Inline[] {
  const found = INLINE.exec(text);
  if (!found) return text ? [{ ...style, text }] : [];
  const [whole, code, bold, italic, label, href] = found;
  const middle: Inline[] = code !== undefined ? [{ ...style, code: true, text: code }]
    : bold !== undefined ? inline(bold, { ...style, bold: true })
    : italic !== undefined ? inline(italic, { ...style, italic: true })
    : inline(label, { ...style, href });
  return [...inline(text.slice(0, found.index), style), ...middle, ...inline(text.slice(found.index + whole.length), style)];
}

export function parseMarkdown(source: string): Block[] {
  const blocks: Block[] = [];
  let code: string[] | null = null;
  for (const line of source.replace(/\r\n?/g, '\n').split('\n')) {
    if (/^\s*```/.test(line)) {
      if (code) blocks.push({ type: 'code', text: code.join('\n') });
      code = code ? null : [];
      continue;
    }
    if (code) { code.push(line); continue; }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    const item = /^(\s*)[-*]\s+(.*)$/.exec(line);
    if (heading) blocks.push({ type: 'heading', level: heading[1].length, content: inline(heading[2]) });
    else if (item) blocks.push({ type: 'item', depth: item[1].length >= 2 ? 1 : 0, content: inline(item[2]) });
    else if (line.trim()) blocks.push({ type: 'paragraph', content: inline(line.trim()) });
  }
  if (code) blocks.push({ type: 'code', text: code.join('\n') });
  return blocks;
}
