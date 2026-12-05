import http from 'node:http';
import { fork } from 'node:child_process';
import { timingSafeEqual } from 'node:crypto';

// This entrypoint owns environment configuration. The API never imports PDF.js.
const config = { port: Number(process.env.PDF_WORKER_PORT ?? 3138),
  host: process.env.PDF_WORKER_HOST ?? '127.0.0.1', secret: process.env.PDF_WORKER_SECRET };
if (!config.secret || config.secret.length < 24) throw new Error('PDF_WORKER_SECRET must contain at least 24 characters');
let busy = false;
const authorized = value => {
  const actual = Buffer.from(value ?? ''), expected = Buffer.from(config.secret);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
};
const send = (res, status, data) => { res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(data)); };

http.createServer(async (req, res) => {
  if (req.url === '/health' && req.method === 'GET') return send(res, 200, { ok: true });
  if (req.url !== '/parse' || req.method !== 'POST') return send(res, 404, { error: 'not-found' });
  if (!authorized(req.headers['x-pdf-worker-secret'])) return send(res, 401, { error: 'unauthorized' });
  if (busy) return send(res, 503, { error: 'pdf-worker-busy' });
  busy = true;
  let child;
  const deadline = setTimeout(() => { child?.kill('SIGKILL'); if (!res.writableEnded) send(res, 408, { error: 'pdf-parse-timeout' }); req.destroy(); }, 10000);
  try {
    const chunks = []; let length = 0;
    for await (const chunk of req) {
      length += chunk.length;
      if (length > 20 * 1024 * 1024) { send(res, 413, { error: 'pdf-byte-limit' }); return; }
      chunks.push(chunk);
    }
    if (res.writableEnded) return;
    child = fork(new URL('./parse.mjs', import.meta.url), [], {
      execArgv: ['--max-old-space-size=128'], stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    const result = await new Promise((resolve, reject) => {
      child.once('message', resolve);
      child.once('error', reject);
      child.once('exit', () => reject(new Error('pdf-worker-exited')));
      child.send({ bytes: Buffer.concat(chunks).toString('base64') });
    });
    if (!res.writableEnded) send(res, result.ok ? 200 : 422, result.ok ? result.metadata : { error: result.error });
  } catch {
    if (!res.writableEnded && !res.destroyed) send(res, 503, { error: 'pdf-worker-unavailable' });
  } finally {
    clearTimeout(deadline); child?.kill('SIGKILL'); busy = false;
  }
}).listen(config.port, config.host);
