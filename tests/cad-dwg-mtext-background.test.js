import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as acad from '@node-projects/acad-ts';
import { patchMTextBackgroundWriter } from '../src/cad/dwg.js';

function writeDxf(doc) {
    const chunks = [];
    const stream = { write(text) { chunks.push(text); }, flush() {}, close() {}, dispose() {} };
    new acad.DxfWriter(stream, doc).write();
    return chunks.join('');
}

test('MTEXT com máscara de fundo sem cor (flag 2, como lido do DWG) não derruba a conversão DXF', () => {
    patchMTextBackgroundWriter(acad);
    const doc = new acad.CadDocument();
    const mtext = new acad.MText();
    mtext.value = 'PARACATU';
    mtext.backgroundFillFlags = 2;
    mtext.backgroundColor = null;
    doc.entities.add(mtext);

    const dxf = writeDxf(doc);

    assert.match(dxf, /PARACATU/);
    assert.match(dxf, /\n\s*90\r?\n\s*2\r?\n/, 'flag da máscara preservada');
    assert.equal(mtext.backgroundColor, null, 'entidade lida não é alterada');
});
