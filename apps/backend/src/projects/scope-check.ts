/**
 * Does each affected instance of a finding lie in the project's scope? Only what names a machine is judged: a URL, a host
 * name or an IP address. A file path, a class name or a relative path says nothing about the host, so it is never flagged.
 * Ports and paths are not compared. A sub-domain is in scope only when the scope says so with a wildcard.
 */
export type ScopeSource = { subType?: string | null; scope?: string | null; networkScope?: unknown };

type Rules = { hosts: Set<string>; suffixes: string[]; ranges: [number, number][] };

// Endings that make "name.ending" a file rather than a domain.
const FILE_ENDINGS = new Set(('apk aab ipa exe dll so dylib jar class java kt swift m cs cpp c h py rb go rs js jsx ts tsx php asp aspx jsp ' +
  'html htm css xml json yml yaml toml ini cfg conf config properties plist gradle txt md log csv sql db sqlite pem key crt cer pfx png jpg jpeg gif svg pdf zip bak').split(' '));
// An Android or iOS package name (com.acme.wallet) is not a host.
const PACKAGE_NAME = /^(com|org|net|io|in|co|app|dev)\.[a-z0-9_]+\.[a-z0-9_.]+$/;

const ipNumber = (text: string): number | null => {
  const parts = text.split('.').map(Number);
  return parts.length === 4 && /^(\d{1,3}\.){3}\d{1,3}$/.test(text) && parts.every((p) => p <= 255)
    ? parts.reduce((n, p) => n * 256 + p, 0)
    : null;
};

const isDomain = (host: string) => {
  if (!/^([a-z0-9_]([a-z0-9_-]*[a-z0-9_])?\.)+[a-z]{2,24}$/.test(host)) return false;
  return !FILE_ENDINGS.has(host.slice(host.lastIndexOf('.') + 1)) && !PACKAGE_NAME.test(host);
};

/** The host one word names, or null when it names none. */
function hostOf(word: string): string | null {
  if (word.length > 2048) return null; // longer than any host or URL worth judging
  const opened = word.trim().toLowerCase().replace(/^[("'<[]+(?=[a-z0-9*])/, '');
  // Trimmed by hand: a "[...]+$" pattern takes quadratic time on a long run of punctuation.
  let end = opened.length;
  while (end && ')"\'>,;.]'.includes(opened[end - 1])) end--;
  const text = opened.slice(0, end);
  if (!text || text.startsWith('/') || text.includes('\\')) return null;
  const url = /^[a-z][a-z0-9+.-]*:\/\/(?:[^/?#@]*@)?(\[[0-9a-f:.]+\]|[^/?#:]+)/.exec(text);
  if (url) return url[1].replace(/^\[|\]$/g, '').replace(/\.$/, '') || null;
  if (/^\[?[0-9a-f]{0,4}(:[0-9a-f]{0,4}){2,7}\]?$/.test(text)) return text.replace(/^\[|\]$/g, '');
  const bare = text.split(/[/?#]/)[0].replace(/:\d+$/, '').replace(/\.$/, '');
  return ipNumber(bare) !== null || bare === 'localhost' || isDomain(bare) ? bare : null;
}

/** The host an affected instance is about: the first one it names (a URL given as a parameter comes later). */
export function instanceHost(instance: string): string | null {
  for (const word of instance.split(/[\s,;|]+/)) {
    const host = hostOf(word);
    if (host) return host;
  }
  return null;
}

function addEntry(rules: Rules, entry: string) {
  const text = entry.trim().toLowerCase();
  const wildcard = /^(?:[a-z][a-z0-9+.-]*:\/\/)?\*\.([a-z0-9.-]+)/.exec(text);
  if (wildcard) return void rules.suffixes.push(`.${wildcard[1].replace(/\.$/, '')}`);
  const block = /^(\d{1,3}(?:\.\d{1,3}){3})\/(\d{1,2})$/.exec(text);
  if (block && ipNumber(block[1]) !== null && Number(block[2]) <= 32) {
    const size = 2 ** (32 - Number(block[2]));
    const start = Math.floor(ipNumber(block[1])! / size) * size;
    return void rules.ranges.push([start, start + size - 1]);
  }
  const range = /^(\d{1,3}(?:\.\d{1,3}){3})-(\d{1,3}(?:\.\d{1,3}){3}|\d{1,3})$/.exec(text);
  if (range) {
    const from = ipNumber(range[1]);
    const to = ipNumber(range[2].includes('.') ? range[2] : `${range[1].replace(/\d+$/, '')}${range[2]}`);
    if (from !== null && to !== null && to >= from) return void rules.ranges.push([from, to]);
  }
  const host = hostOf(text);
  if (host) rules.hosts.add(host);
}

function scopeRules(project: ScopeSource): Rules {
  const rules: Rules = { hosts: new Set(), suffixes: [], ranges: [] };
  const rows = Array.isArray(project.networkScope) ? (project.networkScope as { ip?: unknown; domainHostname?: unknown }[]) : [];
  const text = [project.scope ?? '', ...rows.flatMap((r) => [String(r?.ip ?? ''), String(r?.domainHostname ?? '')])].join('\n');
  // "10.0.0.1 - 10.0.0.20" is one entry.
  for (const entry of text.replace(/(\d)\s*[-–]\s*(?=\d)/g, '$1-').split(/[\s,;|]+/)) if (entry) addEntry(rules, entry);
  return rules;
}

const inScope = (rules: Rules, host: string) => {
  const ip = ipNumber(host);
  return rules.hosts.has(host)
    || (ip === null ? rules.suffixes.some((s) => host.endsWith(s)) : rules.ranges.some(([from, to]) => ip >= from && ip <= to));
};

/**
 * For each list of affected instances, the ones outside the scope. `checkable` is false when the scope names no host at
 * all (or for code review, which has none): nothing can be said then, which is not the same as everything matching.
 */
export function checkScope(project: ScopeSource, findings: { affectedInstances?: string[] | null }[]) {
  const rules = scopeRules(project);
  const named = findings.some((f) => (f.affectedInstances ?? []).some((i) => instanceHost(i)));
  const checkable = project.subType !== 'SCR' && rules.hosts.size + rules.suffixes.length + rules.ranges.length > 0;
  const outside = findings.map((f) => (checkable
    ? (f.affectedInstances ?? []).filter((i) => { const host = instanceHost(i); return host !== null && !inScope(rules, host); })
    : []));
  return { checkable, unchecked: !checkable && named && project.subType !== 'SCR', outside };
}
