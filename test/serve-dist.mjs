import { readFile, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import { projectShareUrl } from '../src/juicescan-share.js';
import {
  injectProjectPreviewMeta,
  loadProjectPreview,
  parseProjectReference,
} from '../src/project-preview-server.mjs';

const root = resolve('dist');
const port = Number(process.env.PORT || 3000);
const contentTypes = {
  '.css': 'text/css; charset=utf-8',
  '.gif': 'image/gif',
  '.png': 'image/png',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url || '/', 'http://localhost');
    const projectReference = parseProjectReference(url.searchParams.get('project'));
    if (url.pathname === '/project-og.png') {
      if (!projectReference) throw new Error('invalid project preview');
      response.writeHead(302, { location: projectShareUrl(projectReference.chainId, projectReference.projectId) + '/card.png' });
      response.end();
      return;
    }
    // /ipfs/<cid>/… serves dist/ the way a path gateway serves the published directory.
    const relative = decodeURIComponent(url.pathname).replace(/^\/ipfs\/[^/]+(?=\/)/, '').replace(/^\/+/, '') || 'index.html';
    const file = resolve(join(root, relative));
    if (file !== root && !file.startsWith(root + sep)) throw new Error('outside dist');
    if (!(await stat(file)).isFile()) throw new Error('not a file');
    let body = await readFile(file);
    if (projectReference && relative === 'index.html') {
      const preview = await loadProjectPreview(projectReference).catch(() => null);
      body = Buffer.from(injectProjectPreviewMeta(body.toString('utf8'), projectReference, preview));
    }
    response.writeHead(200, {
      'cache-control': 'no-store',
      'content-type': contentTypes[extname(file)] || 'application/octet-stream',
      'x-content-type-options': 'nosniff',
    });
    response.end(body);
  } catch {
    response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    response.end('Not found');
  }
});

server.listen(port, '127.0.0.1', () => {
  console.log(`Serving dist at http://127.0.0.1:${port}`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
