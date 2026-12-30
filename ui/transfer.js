// Bringing notes in from .enex files, and taking everything out as a zip.
// Both run in the browser, so big files don't strain the server.
import { api, h, load, panel, uid, upload } from '/app.js';

const pause = (ms) => new Promise((r) => setTimeout(r, ms));
// Ride out a dropped connection: a repeated save of the same note is harmless.
async function keepTrying(fn) {
  for (let i = 0; ; i++) {
    try { return await fn(); } catch (e) { if (!e.offline || i >= 4) throw e; await pause(1000 * 2 ** i); }
  }
}

/* ---------- import ---------- */

// Yields one <note>…</note> at a time, so a huge export never sits in memory whole.
export async function* notesIn(stream) {
  const reader = stream.pipeThrough(new TextDecoderStream()).getReader();
  let buf = '', from = 0;
  for (;;) {
    let end;
    while ((end = buf.indexOf('</note>', from)) >= 0) {
      const start = buf.search(/<note[\s>]/);
      if (start >= 0 && start < end) yield buf.slice(start, end + 7);
      buf = buf.slice(end + 7); from = 0;
    }
    from = Math.max(0, buf.length - 7);
    const { value, done } = await reader.read();
    if (done) return;
    buf += value;
  }
}

const stamp = (s) => { const m = s?.match(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/); return m ? Date.UTC(m[1], m[2] - 1, m[3], m[4], m[5], m[6]) : undefined; };
const BLOCK = /^(div|p|ul|ol|table|tr|blockquote|pre|h[1-6]|hr|section|article)$/;

export function toText(html) {
  // Parsed as an inert document: scripts don't run and images don't load.
  const doc = new DOMParser().parseFromString(html.replace(/<\?xml[^>]*\?>|<!DOCTYPE[^>]*>/gi, '').replace(/<(en-todo|en-media)([^>]*?)\/>/gi, '<$1$2></$1>'), 'text/html');
  const checks = [];
  let out = '';
  const nl = () => { if (out && !out.endsWith('\n')) out += '\n'; };
  const walk = (node, list) => {
    for (const c of [...node.childNodes]) {
      if (c.nodeType === 3) { out += list === 'pre' ? c.data : c.data.replace(/\s+/g, ' ').replace(/^ /, /(^|\s)$/.test(out) ? '' : ' '); continue; }
      if (c.nodeType !== 1) continue;
      const t = c.localName;
      if (t === 'script' || t === 'style' || t === 'title') continue;
      if (t === 'br') { out += '\n'; continue; }
      if (t === 'hr') { nl(); out += '\n'; continue; }
      if (t === 'en-crypt') { out += '[Encrypted text was not imported]'; continue; }
      const todo = t === 'en-todo' ? c.getAttribute('checked') === 'true' : t === 'li' && /--en-checked/.test(c.getAttribute('style') || '') ? /--en-checked:\s*true/.test(c.getAttribute('style')) : null;
      if (t === 'en-todo') { // the words after the box, up to the end of its line, become the item
        const rest = []; let s = c.nextSibling;
        while (s && s.localName !== 'br' && s.localName !== 'en-todo' && !BLOCK.test(s.localName || '')) { rest.push(s); s = s.nextSibling; }
        const text = [c, ...rest].map((x) => x.textContent).join('').replace(/\s+/g, ' ').trim();
        rest.forEach((x) => { x.textContent = ''; });
        if (text) checks.push({ t: text, done: todo });
        continue;
      }
      if (todo !== null) { const text = c.textContent.replace(/\s+/g, ' ').trim(); if (text) checks.push({ t: text, done: todo }); continue; }
      if (t === 'a' && /^https?:/i.test(c.getAttribute('href') || '')) {
        const text = c.textContent.replace(/\s+/g, ' ').trim(), href = c.getAttribute('href').replace(/[\s)]/g, encodeURIComponent);
        out += !text || text === href ? href : `[${text.replace(/[[\]]/g, '')}](${href})`; continue;
      }
      if (t === 'td' || t === 'th') { if (c.previousElementSibling) out += ' | '; const was = out; out = ''; walk(c); out = was + out.trim().replace(/\s*\n\s*/g, ' '); continue; }
      if (t === 'li') { nl(); out += '- '; walk(c, list); nl(); continue; }
      if (BLOCK.test(t)) { nl(); const hd = t.match(/^h([1-6])$/); if (hd) out += '#'.repeat(Math.min(3, +hd[1])) + ' '; walk(c, t === 'pre' ? 'pre' : list); nl(); if (t === 'p' || hd) out += '\n'; continue; }
      walk(c, list);
    }
  };
  walk(doc.body);
  return { body: out.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').replace(/^- *\n/gm, '- ').trim(), checks };
}

export function readNote(xml) {
  const doc = new DOMParser().parseFromString(xml, 'text/xml');
  if (doc.querySelector('parsererror')) return null;
  const root = doc.documentElement;
  const val = (el, name) => [...el.children].find((c) => c.localName === name)?.textContent.trim();
  const { body, checks } = toText(val(root, 'content') || '');
  const files = [...root.children].filter((c) => c.localName === 'resource').map((r, i) => {
    const type = val(r, 'mime') || 'application/octet-stream';
    const attrs = [...r.children].find((c) => c.localName === 'resource-attributes');
    const bin = atob((val(r, 'data') || '').replace(/\s+/g, ''));
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    return new File([bytes], (attrs && val(attrs, 'file-name')) || `attachment-${i + 1}.${type.split('/')[1]?.split(/[+;]/)[0] || 'bin'}`, { type });
  });
  const created = stamp(val(root, 'created'));
  return { title: val(root, 'title') || '', body, checks, tags: [...root.children].filter((c) => c.localName === 'tag').map((c) => c.textContent), created, updated: stamp(val(root, 'updated')) || created, files };
}

export async function importNotes(file) {
  const line = h('p', { role: 'status' }, 'Starting…');
  let stop = false;
  const d = panel('Bringing in your notes', 'Keep this open until it finishes.', line);
  d.addEventListener('close', () => { stop = true; });
  let done = 0; const missed = [];
  try {
    const name = file.name.replace(/\.enex$/i, '').slice(0, 60) || 'Imported';
    const book = uid();
    let made = false;
    for await (const xml of notesIn(file.stream())) {
      if (stop) break;
      let n = null;
      try { n = readNote(xml); } catch { /* counted below */ }
      if (!n) { missed.push('A note that couldn’t be read'); continue; }
      if (!made) { await keepTrying(() => api('PUT', 'books/' + book, { name })); made = true; }
      const id = uid(), { files, ...note } = n;
      try { await keepTrying(() => api('PUT', 'notes/' + id, { base: 0, book, pinned: 0, ...note })); done++; }
      catch (e) { if (e.offline) throw e; missed.push(`${n.title || 'Untitled'}: ${e.message}`); continue; }
      for (const f of files) {
        try { await keepTrying(() => upload(id, f)); } catch (e) { if (e.offline) throw e; missed.push(`${f.name} in ${n.title || 'Untitled'}: ${e.message}`); }
      }
      line.textContent = `${done} note${done === 1 ? '' : 's'} so far…`;
    }
    line.textContent = done || missed.length ? `Brought in ${done} note${done === 1 ? '' : 's'}, into a new private notebook called ${name}.` : 'There were no notes in that file.';
  } catch (e) { line.textContent = `Stopped after ${done} note${done === 1 ? '' : 's'}: ${e.message}`; }
  if (missed.length) line.after(h('div.box', {}, h('b', {}, `${missed.length} thing${missed.length === 1 ? '' : 's'} didn’t come across:`), h('ul', {}, missed.slice(0, 50).map((m) => h('li', {}, m)))));
  await load().catch(() => {});
}

/* ---------- export ---------- */

const TABLE = Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n; });
const crc = (b) => { let c = ~0; for (const x of b) c = TABLE[(c ^ x) & 255] ^ (c >>> 8); return ~c >>> 0; };

// A plain, uncompressed zip. files: [{ name, data: Uint8Array, at }]
export function zip(files) {
  const parts = [], index = []; let at = 0;
  const enc = new TextEncoder();
  for (const f of files) {
    const name = enc.encode(f.name), d = new Date(f.at || Date.now()), y = Math.max(1980, d.getFullYear());
    const head = new DataView(new ArrayBuffer(26));
    [20, 0x0800, 0, (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), ((y - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()].forEach((v, i) => head.setUint16(i * 2, v, true));
    head.setUint32(10, crc(f.data), true); head.setUint32(14, f.data.length, true); head.setUint32(18, f.data.length, true); head.setUint16(22, name.length, true);
    parts.push(new Uint8Array([80, 75, 3, 4]), head.buffer, name, f.data);
    const tail = new DataView(new ArrayBuffer(14)); tail.setUint32(10, at, true);
    index.push(new Uint8Array([80, 75, 1, 2, 20, 0]), head.buffer, tail.buffer, name);
    at += 30 + name.length + f.data.length;
  }
  const size = index.reduce((s, p) => s + p.byteLength, 0), end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true); end.setUint32(12, size, true); end.setUint32(16, at, true);
  return new Blob([...parts, ...index, end.buffer], { type: 'application/zip' });
}

const safe = (s) => (s || 'Untitled').replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').replace(/^[. ]+|[. ]+$/g, '').slice(0, 80) || 'Untitled';
export async function exportNotes() {
  const line = h('p', { role: 'status' }, 'Starting…');
  let stop = false, count = 0;
  const d = panel('Exporting everything', 'Every note and file you can open.', line);
  d.addEventListener('close', () => { stop = true; });
  try {
    const out = [], used = new Set(), missed = [];
    const free = (path, ext) => { let p = path + ext, i = 2; while (used.has(p.toLowerCase())) p = `${path} ${i++}${ext}`; used.add(p.toLowerCase()); return p; };
    for (let after = 0; ;) {
      const { notes } = await keepTrying(() => api('GET', 'export?after=' + after));
      if (!notes.length || stop) break;
      for (const n of notes) {
        after = n.n;
        const path = free(`${safe(n.book)}/${safe(n.title)}`, '.md');
        const links = [];
        for (const f of n.files) {
          const dot = f.name.lastIndexOf('.'), base = safe(dot > 0 ? f.name.slice(0, dot) : f.name), ext = dot > 0 ? '.' + safe(f.name.slice(dot + 1)) : '';
          const r = await fetch('/api/files/' + f.id).catch(() => null);
          if (!r?.ok) { missed.push(f.name); continue; }
          const p = free(`${safe(n.book)}/files/${base}`, ext);
          out.push({ name: p, data: new Uint8Array(await r.arrayBuffer()), at: n.updated });
          links.push(`- [${f.name}](<${p.slice(p.indexOf('/') + 1)}>)`);
        }
        const text = [`# ${n.title || 'Untitled'}`, n.body, n.checks.map((c) => `- [${c.done ? 'x' : ' '}] ${c.t}`).join('\n'), links.join('\n'), n.tags.map((t) => '#' + t).join(' '), `Created ${new Date(n.created).toISOString()}, updated ${new Date(n.updated).toISOString()}`].filter(Boolean).join('\n\n') + '\n';
        out.push({ name: path, data: new TextEncoder().encode(text), at: n.updated });
        line.textContent = `${++count} note${count === 1 ? '' : 's'} so far…`;
      }
    }
    if (stop) return;
    const now = new Date(), day = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((x) => String(x).padStart(2, '0')).join('-');
    const a = h('a', { href: URL.createObjectURL(zip(out)), download: `tuckaway-${day}.zip` });
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    line.textContent = `Exported ${count} note${count === 1 ? '' : 's'}.${missed.length ? ` These files couldn’t be read: ${missed.join(', ')}.` : ''}`;
  } catch (e) { line.textContent = `The export stopped: ${e.message}`; }
}
