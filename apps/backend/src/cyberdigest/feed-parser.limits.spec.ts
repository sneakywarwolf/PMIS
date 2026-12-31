import { htmlToText, parseFeed } from './feed-parser';
import { canonicalUrl } from './normalize';

// A hostile or compromised feed must not stall the event loop. The limits are far above what the linear code needs.
const ms = (work: () => unknown) => {
  const start = Date.now();
  work();
  return Date.now() - start;
};

describe('hostile feed fields', () => {
  it.each(['<', '<script', '<style', '<script></style>', '<a <b '])('cleans a flood of %j quickly', (token) => {
    expect(ms(() => htmlToText(token.repeat(300_000 / token.length)))).toBeLessThan(2000);
  });

  it('parses a full feed of crafted authors, titles and summaries quickly', () => {
    const flood = '&lt;script'.repeat(2000);
    const entry = (i: number) => `<entry><title>t ${flood}</title><link href="https://a.example/${i}"/><author><name>${flood}</name></author><summary>${flood}</summary></entry>`;
    const xml = `<feed>${Array.from({ length: 200 }, (_, i) => entry(i)).join('')}</feed>`;
    let count = 0;
    expect(ms(() => (count = parseFeed(xml).length))).toBeLessThan(5000);
    expect(count).toBe(200);
  });

  it('drops an entry with an over-long link, and canonicalUrl refuses or handles long paths quickly', () => {
    const long = `https://a.example/${'/'.repeat(40_000)}x`;
    expect(parseFeed(`<feed><entry><title>t</title><link href="${long}"/></entry></feed>`)).toEqual([]);
    expect(canonicalUrl(long)).toBeNull();
    expect(ms(() => canonicalUrl(`https://a.example/${'/'.repeat(4000)}x`))).toBeLessThan(500);
    expect(canonicalUrl('https://a.example/post///')).toBe('https://a.example/post');
  });

  it('cleans ordinary markup as before', () => {
    expect(htmlToText('<p>One <b>two</b></p><SCRIPT type="x">alert(1)</script><style>a{}</style> three &amp; four')).toBe('One two three & four');
    expect(htmlToText('a &lt;img src=x&gt; b < c')).toBe('a b < c');
    expect(htmlToText('<script>never closed')).toBe('never closed');
  });
});
