// A local stand-in server for trying the screens: node test/serve.mjs, then open http://localhost:8788
// Pick who you are with ?as=sam (kept in a cookie). For tests only.
import http from 'node:http';
import worker from '../src/index.js';
import { fakeDB, fakeR2, access } from './fake.mjs';
const env = { DB: fakeDB(), FILES: fakeR2() };
export const server = http.createServer(async (q, s) => {
  const url = new URL(q.url, 'http://' + q.headers.host);
  const as = url.searchParams.get('as');
  if (as) { s.writeHead(302, { 'set-cookie': `as=${as}; Path=/`, location: '/' }); return s.end(); }
  const who = /as=(\w+)/.exec(q.headers.cookie || '')?.[1] || 'sam';
  const chunks = []; for await (const c of q) chunks.push(c);
  const r = await worker.fetch(new Request(url, { method: q.method, headers: q.headers, body: chunks.length ? Buffer.concat(chunks) : undefined }), env, access(who + '@example.com', who[0].toUpperCase() + who.slice(1)));
  s.writeHead(r.status, Object.fromEntries(r.headers)); s.end(Buffer.from(await r.arrayBuffer()));
}).listen(8788, '127.0.0.1');
