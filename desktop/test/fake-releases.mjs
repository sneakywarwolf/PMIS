// node test/fake-releases.mjs <folder with PMIS-Setup-x.y.z.exe, PMIS-update.json(.sig)> <port>: a stand-in for GitHub releases.
import { createServer } from 'node:http';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const [dir, port] = process.argv.slice(2);
const names = readdirSync(dir).filter((n) => /^PMIS-(Setup-[0-9.]+\.exe|update\.json(\.sig)?)$/.test(n));
const { version } = JSON.parse(readFileSync(path.join(dir, 'PMIS-update.json'), 'utf8'));
const base = `http://127.0.0.1:${port}`;
createServer((req, res) => {
  const name = req.url.slice(1);
  if (name === 'releases') {
    return res.end(JSON.stringify([{ tag_name: `v${version}`, assets: names.map((n) => ({ name: n, browser_download_url: `${base}/${n}` })) }]));
  }
  if (!names.includes(name)) return res.writeHead(404).end();
  res.end(readFileSync(path.join(dir, name)));
}).listen(Number(port), '127.0.0.1');
