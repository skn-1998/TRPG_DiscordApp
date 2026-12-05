import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';

const root = dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
const resource = folder => `${join(root, folder).replaceAll('\\', '/')}/`;
export async function parsePdf(bytes) {
  if (bytes.length === 0 || bytes.length > 20 * 1024 * 1024) throw new Error('pdf-byte-limit');
  const task = pdfjs.getDocument({
    data: new Uint8Array(bytes), isEvalSupported: false, enableXfa: false, verbosity: 0,
    cMapUrl: resource('cmaps'), cMapPacked: true,
    standardFontDataUrl: resource('standard_fonts'), wasmUrl: resource('wasm'),
  });
  // Encrypted documents, including ones with an empty user password, are outside v1.
  let encrypted = false;
  task.onPassword = () => { encrypted = true; void task.destroy(); };
  try {
    const doc = await task.promise;
    if (doc.numPages < 1 || doc.numPages > 20) throw new Error('pdf-page-limit');
    const { info } = await doc.getMetadata();
    if (info.EncryptFilterName) throw new Error('pdf-encrypted');
    const fields = await doc.getFieldObjects();
    if (info.IsSignaturesPresent || Object.values(fields ?? {}).flat().some(v => v.type === 'signature')) throw new Error('pdf-signature-unsupported');
    if (info.IsXFAPresent && !info.IsAcroFormPresent) throw new Error('pdf-xfa-unsupported');
    const pages = [], widgets = [], warnings = [];
    let widgetCount = 0, unsupported = 0, annotations = 0;
    for (let pageIndex = 0; pageIndex < doc.numPages; pageIndex++) {
      const page = await doc.getPage(pageIndex + 1);
      const viewport = page.getViewport({ scale: 1, rotation: page.rotate });
      const { width, height } = viewport;
      if (![width, height].every(v => Number.isFinite(v) && v > 0 && v <= 16384) || width * height > 16777216) throw new Error('pdf-page-geometry-limit');
      pages.push({ pageIndex, widthAtScale1: width, heightAtScale1: height,
        rotation: page.rotate, cropBox: [...page.view], userUnit: page.userUnit });
      for (const a of await page.getAnnotations({ intent: 'display' })) {
        if (a.subtype !== 'Widget') { annotations++; continue; }
        if (++widgetCount > 2000) throw new Error('pdf-widget-limit');
        if (a.fieldType === 'Sig') throw new Error('pdf-signature-unsupported');
        const kind = a.fieldType === 'Tx' ? 'text' : a.fieldType === 'Btn' && a.checkBox ? 'checkbox' : null;
        if (!kind) { unsupported++; continue; }
        const [x1, y1, x2, y2] = a.rect;
        const points = [[x1,y1],[x1,y2],[x2,y1],[x2,y2]].map(p => viewport.convertToViewportPoint(...p));
        const left = Math.round(Math.max(0, Math.min(...points.map(p => p[0]))) / width * 1000000);
        const top = Math.round(Math.max(0, Math.min(...points.map(p => p[1]))) / height * 1000000);
        const right = Math.round(Math.min(width, Math.max(...points.map(p => p[0]))) / width * 1000000);
        const bottom = Math.round(Math.min(height, Math.max(...points.map(p => p[1]))) / height * 1000000);
        if (right <= left || bottom <= top) { unsupported++; continue; }
        // IDs belong to this immutable catalog; no future reparse relies on PDF.js IDs.
        widgets.push({ sourceWidgetId: `widget_${pageIndex}_${widgetCount}`, pageIndex, kind,
          fieldName: typeof a.fieldName === 'string' ? a.fieldName.slice(0, 512) : '',
          rect: { x: left, y: top, width: right-left, height: bottom-top } });
      }
      page.cleanup();
    }
    if (unsupported) warnings.push(`自動検出に未対応の入力欄が${unsupported}件あります。必要な位置に手動で枠を追加してください。`);
    if (annotations) warnings.push('元PDFの注釈・リンク・フォームの表示は背景に含めません。');
    return { detectorVersion: `pdfjs-${pdfjs.version}-page-view-v1`, pages, widgets, warnings };
  } catch (error) { if (encrypted) throw new Error('pdf-encrypted'); throw error; }
  finally { await task.destroy(); }
}

if (process.send) {
  process.once('message', async message => {
    try { process.send({ ok: true, metadata: await parsePdf(Buffer.from(message.bytes, 'base64')) }); }
    catch (error) { process.send({ ok: false, error: error.name === 'PasswordException' ? 'pdf-encrypted' : error.message }); }
    finally { process.disconnect(); }
  });
}
