import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
const dir = process.cwd();
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript', '.mjs': 'application/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };
const server = http.createServer((req, res) => {
  const urlPath = (req.url || '/').split('?')[0];
  const rel = urlPath === '/' ? '/swap.html' : urlPath;
  const full = path.resolve(dir, '.' + rel);
  if (!full.startsWith(dir) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
    res.writeHead(404); res.end('Not found'); return;
  }
  const ext = path.extname(full).toLowerCase();
  res.writeHead(200, { 'Content-Type': mime[ext] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  fs.createReadStream(full).pipe(res);
});
server.listen(8787, '127.0.0.1', () => console.log('Listening on http://localhost:8787/swap.html'));
