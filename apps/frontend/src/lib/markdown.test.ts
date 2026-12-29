import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inline, parseMarkdown } from './markdown.ts';

test('headings, lists and paragraphs lose their marks', () => {
  assert.deepEqual(parseMarkdown('## Highlights\r\n\r\n### Fix\r\n- one\r\n  - two\r\nplain'), [
    { type: 'heading', level: 2, content: [{ text: 'Highlights' }] },
    { type: 'heading', level: 3, content: [{ text: 'Fix' }] },
    { type: 'item', depth: 0, content: [{ text: 'one' }] },
    { type: 'item', depth: 1, content: [{ text: 'two' }] },
    { type: 'paragraph', content: [{ text: 'plain' }] },
  ]);
});

test('bold, italic, code and https links, also inside one another', () => {
  assert.deepEqual(inline('a **b `c*d` e** *f* [g](https://x.test/h)'), [
    { text: 'a ' }, { text: 'b ', bold: true }, { text: 'c*d', bold: true, code: true }, { text: ' e', bold: true },
    { text: ' ' }, { text: 'f', italic: true }, { text: ' ' }, { text: 'g', href: 'https://x.test/h' },
  ]);
});

test('HTML and links that are not https stay text', () => {
  for (const source of ['<img src=x onerror=alert(1)>', '[x](javascript:alert(1))', '[x](http://a.test)', '2 * 3 * 4']) {
    assert.deepEqual(inline(source), [{ text: source }]);
  }
});

test('a fenced block keeps its lines as written, closed or not', () => {
  assert.deepEqual(parseMarkdown('```bash\n# not a heading\n```'), [{ type: 'code', text: '# not a heading' }]);
  assert.deepEqual(parseMarkdown('```\nx'), [{ type: 'code', text: 'x' }]);
});
