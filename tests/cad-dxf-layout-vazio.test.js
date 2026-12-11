// Regressão (07/12/2026): desde a abertura de layouts (ce263550f, 30/11), o "Layout1" vazio que AutoCAD,
// SolidWorks e o próprio Traço gravam por padrão virava folha ao abrir o DXF. Com isso, salvar em DWG falhava
// ("Desenhos com layouts devem ser salvos em .traco.") e salvar em DXF avisava que as folhas se perderiam.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createDocument, addEntities } from '../src/cad/document.js';
import { parseDxf, writeDxf } from '../src/cad/dxf.js';

const EDITOR = { preserveBlocks: true, preserveDimensions: true, dimensionColor: 1, includeLayouts: true };

test('DXF gravado pelo Traço reabre sem folha fantasma e regrava', () => {
    const doc = addEntities(createDocument(), [{ type: 'line', start: { x: 0, y: 0 }, end: { x: 10, y: 0 }, layer: '0' }]);
    const reopened = parseDxf(writeDxf(doc), EDITOR);
    assert.equal(reopened.layouts, undefined);
    assert.doesNotThrow(() => writeDxf({ ...doc, ...reopened }));
});

test('DXF do SolidWorks com Layout1 vazio não vira documento com layouts', () => {
    const parsed = parseDxf(readFileSync('tests/fixtures/solidworks-cotas-dimtad.dxf', 'latin1'), EDITOR);
    assert.equal(parsed.layouts, undefined);
});

const pairs = (...v) => [...v, ''].join('\n');
const line = (paper, owner, x) => [0, 'LINE', 330, owner, 100, 'AcDbEntity', 67, paper, 8, '0', 10, x, 20, 0, 11, x + 1, 21, 0];
const view = owner => [0, 'VIEWPORT', 330, owner, 100, 'AcDbEntity', 67, 1, 69, 2, 68, 1, 10, 20, 20, 30, 40, 80, 41, 40, 45, 20, 16, 0, 26, 0, 36, 1];
const sheet = (name, owner, order) => [0, 'LAYOUT', 100, 'AcDbLayout', 1, name, 71, order, 330, owner];

test('folha com conteúdo continua sendo layout; só a vazia sai', () => {
    const input = pairs(0, 'SECTION', 2, 'ENTITIES', ...line(0, 'C', 10), ...line(1, 'B', 80), ...view('B'), 0, 'ENDSEC',
        0, 'SECTION', 2, 'OBJECTS', ...sheet('Layout1', 'A', 1), ...sheet('Layout2', 'B', 2), 0, 'ENDSEC', 0, 'EOF');
    const parsed = parseDxf(input, EDITOR);
    assert.deepEqual(parsed.layouts.map(l => [l.name, l.entities.length, l.viewports.length]), [['Layout2', 1, 1]]);
});

test('DWG com Layout1 usado e Layout2 vazio: sem aba fantasma e recuperação 2D aceita', async () => {
    const { acceptDwgProjection, dwgSheets } = await import('../src/cad/dwg.js');
    const dwgLayouts = [
        { name: 'Layout1', viewports: [{ id: 2 }] },
        { name: 'Layout2', viewports: [] },
    ];
    const native = { units: 'mm', entities: [{ type: 'line' }], layouts: [{ name: 'Layout1', entities: [{ type: 'line' }], viewports: [] }] };
    const sheets = dwgSheets(dwgLayouts, native);
    assert.deepEqual(sheets.map(s => s.name), ['Layout1']);
    // O candidato 2D passa por readDxfLayouts, que já descarta a folha vazia.
    const candidate = {
        units: 'mm', entities: [{ type: 'line' }, { type: 'circle' }],
        layouts: [{ name: 'Layout1', entities: [{ type: 'line' }], viewports: [{ id: 2 }] }],
    };
    assert.equal(acceptDwgProjection(native, sheets, candidate), true);
    assert.equal(dwgSheets([{ name: 'Layout1', viewports: [] }], { entities: [] }).length, 0);
});
