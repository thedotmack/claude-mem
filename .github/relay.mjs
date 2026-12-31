// A plain http npm mirror and an npm proxy, for a machine whose own route to npm and GitHub is closed.
import http from 'node:http'; import https from 'node:https'; import net from 'node:net'; import { lookup } from 'node:dns/promises';
const host = 'registry.npmjs.org'; const { address } = await lookup(host, { family: 4 });
http.createServer((q, r) => {
  const up = https.request({ host: address, servername: host, path: q.url, method: q.method, headers: { ...q.headers, host } }, a => { r.writeHead(a.statusCode, a.headers); a.pipe(r); });
  up.on('error', () => r.destroy()); q.pipe(up);
}).listen(4873, '127.0.0.1');
const proxy = http.createServer(); proxy.on('connect', (q, c, head) => {
  const [h, p] = q.url.split(':'); if (h !== host) return c.end('HTTP/1.1 502 no\r\n\r\n');
  const s = net.connect(Number(p), address, () => { c.write('HTTP/1.1 200 ok\r\n\r\n'); s.write(head); s.pipe(c); c.pipe(s); });
  s.on('error', () => c.destroy()); c.on('error', () => s.destroy());
}).listen(4874, '127.0.0.1');
console.log('relay ready');
