import { DOMParser } from '@xmldom/xmldom';

/**
 * RSS 2.0 / Atom parser. Feed content is untrusted: DOCTYPE/ENTITY declarations are refused (no entity tricks), markup
 * is reduced to plain text here and never rendered as HTML later, and nothing is guessed - an unparseable or missing
 * date stays null.
 */
export class FeedParseError extends Error {}

export interface FeedItem {
  externalId: string;
  url: string;
  title: string;
  author: string | null;
  publishedAt: Date | null;
  updatedAt: Date | null;
  /** Plain text taken from the feed's own description/summary. Never generated. */
  description: string;
}

const MAX_ITEMS = 200;
const MAX_URL_CHARS = 2048;

// The patterns these replace (/<[^>]*>/ and a lazy match up to a closing tag) rescan the rest of the text from every
// unclosed "<", which a hostile feed can turn into minutes on the event loop. These walk the text once.
function stripTags(s: string): string {
  let out = '';
  let from = 0;
  for (let open = s.indexOf('<'); open !== -1; open = s.indexOf('<', from)) {
    const close = s.indexOf('>', open + 1);
    if (close === -1) break;
    out += s.slice(from, open) + ' ';
    from = close + 1;
  }
  return out + s.slice(from);
}

/** Removes each <script>...</script> and <style>...</style>, contents included. */
function stripScriptAndStyle(s: string): string {
  const opening = /<(script|style)/gi;
  const unclosed = new Set<string>(); // no closing tag further on: later openings of that kind have none either
  let out = '';
  let from = 0;
  for (let m = opening.exec(s); m; m = opening.exec(s)) {
    const tag = m[1].toLowerCase();
    if (unclosed.has(tag)) continue;
    const closing = new RegExp(`</${tag}>`, 'gi');
    closing.lastIndex = opening.lastIndex;
    if (!closing.exec(s)) {
      unclosed.add(tag);
      continue;
    }
    out += s.slice(from, m.index) + ' ';
    from = opening.lastIndex = closing.lastIndex;
  }
  return out + s.slice(from);
}

export function htmlToText(input: string): string {
  const decoded = stripTags(stripScriptAndStyle(input.replace(/<!\[CDATA\[|\]\]>/g, '')))
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&amp;/g, '&');
  return stripTags(decoded) // entities may have decoded into tags; strip again, text only
    .replace(/\s+/g, ' ')
    .trim();
}

function parseDate(v: string | null | undefined): Date | null {
  if (!v) return null;
  const t = Date.parse(v.trim());
  return Number.isFinite(t) ? new Date(t) : null;
}

function child(el: Element, ...names: string[]): Element | null {
  for (let n = el.firstChild; n; n = n.nextSibling) {
    if (n.nodeType === 1 && names.includes((n as Element).nodeName)) return n as Element;
  }
  return null;
}

// Bound every field before the clean-up, which also runs once per item. A real summary/title is nowhere near this size.
const MAX_FIELD_CHARS = 20_000;

function text(el: Element, ...names: string[]): string {
  const c = child(el, ...names);
  return c ? (c.textContent || '').slice(0, MAX_FIELD_CHARS).trim() : '';
}

export function parseFeed(xml: string): FeedItem[] {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new FeedParseError('Feed contains a DOCTYPE/ENTITY declaration');
  const errors: string[] = [];
  const doc = new DOMParser({ errorHandler: { warning: () => undefined, error: (m: string) => errors.push(m), fatalError: (m: string) => errors.push(m) } }).parseFromString(xml, 'text/xml');
  const root = doc?.documentElement;
  if (!root || errors.length) throw new FeedParseError('Malformed XML');

  const isAtom = root.nodeName === 'feed';
  const isRss = root.nodeName === 'rss' || root.nodeName === 'rdf:RDF';
  if (!isAtom && !isRss) throw new FeedParseError('Not an RSS or Atom feed');

  const nodes = Array.from(root.getElementsByTagName(isAtom ? 'entry' : 'item')).slice(0, MAX_ITEMS);
  const items: FeedItem[] = [];
  for (const el of nodes) {
    let url = '';
    if (isAtom) {
      const links = Array.from(el.getElementsByTagName('link'));
      const alt = links.find((l) => !l.getAttribute('rel') || l.getAttribute('rel') === 'alternate') ?? links[0];
      url = alt?.getAttribute('href') ?? '';
    } else {
      url = text(el, 'link');
    }
    const title = htmlToText(text(el, 'title'));
    if (!url || !title) continue; // an item without a link or title cannot be attributed
    if (url.length > MAX_URL_CHARS) continue; // no real article address is this long, and a cut one would point elsewhere
    const externalId = text(el, 'guid', 'id') || url;
    const authorEl = child(el, 'author', 'dc:creator');
    const author = authorEl ? htmlToText((child(authorEl, 'name')?.textContent || authorEl.textContent || '').slice(0, MAX_FIELD_CHARS)) || null : null;
    items.push({
      externalId,
      url,
      title,
      author,
      publishedAt: parseDate(text(el, 'pubDate', 'published', 'dc:date')),
      updatedAt: parseDate(text(el, 'updated')),
      description: htmlToText(text(el, 'description', 'summary', 'content:encoded', 'content')),
    });
  }
  return items;
}
