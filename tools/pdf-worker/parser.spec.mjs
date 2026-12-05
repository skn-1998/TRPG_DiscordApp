import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePdf } from './parse.mjs';

function fixture({ fields = true, signature = false, rotation = 0 } = {}) {
  const objects = [
    `<< /Type /Catalog /Pages 2 0 R ${fields ? '/AcroForm 4 0 R' : ''} >>`,
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Rotate ${rotation} ${fields ? '/Annots [5 0 R 6 0 R]' : ''} >>`,
    '<< /Fields [5 0 R 6 0 R] >>',
    `<< /Type /Annot /Subtype /Widget /FT /${signature ? 'Sig' : 'Tx'} /T (name) /V (DO_NOT_IMPORT) /Rect [60 600 450 650] /P 3 0 R >>`,
    '<< /Type /Annot /Subtype /Widget /FT /Btn /T (checked) /Rect [60 500 85 525] /P 3 0 R >>'
  ];
  let text = '%PDF-1.7\n'; const offsets = [0];
  for (const [index, object] of objects.entries()) {
    offsets.push(Buffer.byteLength(text)); text += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xref = Buffer.byteLength(text);
  text += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  text += offsets.slice(1).map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('');
  text += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(text);
}

test('detects positions without importing source values and applies original rotation', async () => {
  const result = await parsePdf(fixture({ rotation: 90 }));
  assert.equal(result.pages[0].rotation, 90);
  assert.equal(result.pages[0].widthAtScale1, 800);
  assert.equal(result.widgets.length, 2);
  assert.deepEqual(result.widgets.map(w => w.kind), ['text', 'checkbox']);
  assert.equal(JSON.stringify(result).includes('DO_NOT_IMPORT'), false);
  for (const w of result.widgets) assert.ok(w.rect.x + w.rect.width <= 1000000);
});
test('zero fields is valid and supports manual placement', async () => {
  const result = await parsePdf(fixture({ fields: false }));
  assert.equal(result.pages.length, 1); assert.deepEqual(result.widgets, []);
});
test('signature fields and broken or oversized bytes fail explicitly', async () => {
  await assert.rejects(parsePdf(fixture({ signature: true })), /pdf-signature-unsupported/);
  await assert.rejects(parsePdf(Buffer.from('broken PDF')));
  await assert.rejects(parsePdf(Buffer.alloc(20 * 1024 * 1024 + 1)), /pdf-byte-limit/);
});
