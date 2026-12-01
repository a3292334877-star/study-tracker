import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = path.resolve(process.argv[2] || projectRoot);
const port = Number(process.argv[3] || 8123);
if (!fs.existsSync(root) || !fs.statSync(root).isDirectory() || !Number.isInteger(port) || port < 0 || port > 65535) {
  console.error('Usage: node _tools/server.mjs [ROOT] [PORT] (ROOT must be a directory; PORT 0-65535)');
  process.exit(2);
}
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8',
};
const text = (res, status, message, method) => {
  res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' });
  res.end(method === 'HEAD' ? undefined : message);
};
const server = http.createServer((req, res) => {
  const method = req.method || 'GET';
  if (method !== 'GET' && method !== 'HEAD') { text(res, 405, 'method not allowed', method); return; }
  let pathname;
  try { pathname = decodeURIComponent(new URL(req.url || '/', 'http://localhost').pathname); }
  catch { text(res, 400, 'bad request', method); return; }
  if (pathname.includes('\0')) { text(res, 400, 'bad request', method); return; }
  if (pathname === '/') pathname = '/index.html';
  const file = path.resolve(root, '.' + pathname);
  if (file !== root && !file.startsWith(root + path.sep)) { text(res, 403, 'forbidden', method); return; }
  fs.stat(file, (statError, stat) => {
    if (statError || !stat.isFile()) { text(res, 404, 'not found: ' + pathname, method); return; }
    res.writeHead(200, {
      'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'content-length': stat.size,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    });
    if (method === 'HEAD') { res.end(); return; }
    const stream = fs.createReadStream(file);
    stream.on('error', () => { if (!res.headersSent) text(res, 500, 'read error', method); else res.destroy(); });
    stream.pipe(res);
  });
});
server.on('error', (error) => { console.error('server error: ' + error.message); process.exitCode = 1; });
server.listen(port, '127.0.0.1', () => console.log('serving', root, 'on', server.address().port));
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => server.close(() => { process.exitCode = 0; }));
}
