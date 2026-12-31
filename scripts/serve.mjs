/**
 * Tiny zero-dependency static server for local Studio / browser preview.
 * Usage: node scripts/serve.mjs  → http://127.0.0.1:4173/studio/index.html
 */
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { extname, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const host = '127.0.0.1';
const shouldOpen = process.argv.includes('--open');
const initialPort = Number(process.env.PORT || 4173);
let port = initialPort;
const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
};

const server = createServer((req, res) => {
  try {
    const url = new URL(req.url || '/', `http://${host}:${port}`);
    let pathname = decodeURIComponent(url.pathname);
    if (pathname === '/') {
      res.writeHead(302, { Location: '/studio/index.html' });
      res.end();
      return;
    }
    const target = normalize(resolve(root, `.${pathname}`));
    if (target !== root && !target.startsWith(root + sep)) {
      res.writeHead(403); res.end('Forbidden'); return;
    }
    let file = target;
    if (existsSync(file) && statSync(file).isDirectory()) {
      if (!pathname.endsWith('/')) {
        res.writeHead(302, { Location: `${pathname}/` }); res.end(); return;
      }
      file = resolve(file, 'index.html');
    }
    if (!existsSync(file) || !statSync(file).isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('Not found'); return;
    }
    res.writeHead(200, {
      'Content-Type': types[extname(file).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    createReadStream(file).pipe(res);
  } catch (err) {
    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Server error');
  }
});

let attempts = 0;
server.on('error', (err) => {
  if (err.code === 'EADDRINUSE' && attempts < 25 && !process.env.PORT) {
    attempts += 1;
    port += 1;
    setTimeout(() => server.listen(port, host), 30);
    return;
  }
  console.error(`[clt] server error: ${err.message}`);
  process.exit(1);
});
server.on('listening', () => {
  if (port !== initialPort) console.log(`[clt] port ${initialPort} was busy, switched to ${port}`);
  console.log(`[clt] Static server ready (local only):`);
  console.log(`      Studio:    http://${host}:${port}/studio/index.html`);
  console.log(`      Wallpaper: http://${host}:${port}/wallpaper/index.html`);
  console.log('      Press Ctrl+C to stop.');
  if (shouldOpen && process.platform === 'win32') {
    try {
      spawn('cmd.exe', ['/c', 'start', '', `http://${host}:${port}/studio/index.html`], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      }).unref();
    } catch {
      /* If the browser cannot be opened automatically, the printed URL still works. */
    }
  }
});
server.listen(port, host);
