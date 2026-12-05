import { createRequire } from 'node:module';
import { dirname, resolve, join } from 'node:path';
import { cp, mkdir } from 'node:fs/promises';

const source = dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
const destination = resolve(import.meta.dirname, '../public/pdfjs');
await mkdir(destination, { recursive: true });
await cp(join(source, 'LICENSE'), join(destination, 'LICENSE'));
// Copy only resources used by our canvas renderer; never ship the generic viewer/scripts.
await cp(join(source, 'build/pdf.worker.min.mjs'), join(destination, 'pdf.worker.min.mjs'));
await Promise.all(['cmaps', 'standard_fonts', 'wasm'].map(folder => cp(join(source, folder), join(destination, folder), { recursive: true })));
