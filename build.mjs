// Packs the files in ui/ into src/assets.js so the Worker can serve them itself.
// (Cloudflare's separate static hosting doesn't pass sign-in details to the Worker.)
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const TYPES = {
  'index.html': 'text/html;charset=utf-8', 'style.css': 'text/css;charset=utf-8', 'app.js': 'text/javascript;charset=utf-8',
  'transfer.js': 'text/javascript;charset=utf-8', 'people.js': 'text/javascript;charset=utf-8', 'sw.js': 'text/javascript;charset=utf-8',
  'manifest.webmanifest': 'application/manifest+json', 'icon.svg': 'image/svg+xml',
  'icon-180.png': 'image/png', 'icon-192.png': 'image/png', 'icon-512.png': 'image/png', 'icon-mask.png': 'image/png',
};
// Pictures are stored as base64 and turned back into bytes when served.
const read = (f) => readFileSync(new URL(`ui/${f}`, import.meta.url), f.endsWith('.png') ? 'base64' : 'utf8');
const version = createHash('sha256').update(Object.keys(TYPES).map(read).join()).digest('hex').slice(0, 12);
const assets = Object.fromEntries(Object.entries(TYPES).map(([f, type]) => [`/${f}`, { type, base64: f.endsWith('.png'), body: read(f).replaceAll('__VERSION__', version) }]));
writeFileSync(new URL('src/assets.js', import.meta.url), `// Made by build.mjs from ui/. Edit those files, not this one.\nexport const VERSION = '${version}';\nexport const ASSETS = ${JSON.stringify(assets, null, 1)};\n`);
