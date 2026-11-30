import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDxf, writeDxf } from '../src/cad/dxf.js';
import { Editor } from '../src/cad/editor.js';
import { documentToDwg } from '../src/cad/dwg.js';
import { documentToTraco, tracoToDocument } from '../src/cad/traco-file.js';
import { Viewport } from '../src/cad/viewport.js';
import { History, createDocument, ensureEntityIds } from '../src/cad/document.js';
import { paperProjection } from '../src/cad/layouts.js';
import { serializeDocument } from '../src/cad/storage.js';

const pairs = (...v) => [...v, ''].join('\n');
const line = (paper, owner, x) => [0,'LINE',330,owner,100,'AcDbEntity',67,paper,8,'0',10,x,20,0,11,x+1,21,0];
const view = owner => [0,'VIEWPORT',330,owner,100,'AcDbEntity',67,1,69,2,68,1,10,20,20,30,40,80,41,40,45,20,16,0,26,0,36,1];
const sheet = (name, owner, order) => [0,'LAYOUT',100,'AcDbLayout',1,name,71,order,330,owner];
const input = pairs(0,'SECTION',2,'BLOCKS',0,'BLOCK',330,'A',2,'*Paper_Space0', ...line(1,'A',40), ...view('A'),0,'ENDBLK',0,'ENDSEC',
    0,'SECTION',2,'ENTITIES',...line(0,'C',10),...line(1,'B',80),...view('B'),0,'ENDSEC',
    0,'SECTION',2,'OBJECTS',...sheet('Layout2','B',2),...sheet('Layout1','A',1),0,'ENDSEC',0,'EOF');

test('separa Modelo, folha no bloco e folha na seção ENTITIES', () => {
    const parsed = parseDxf(input, { includeLayouts: true, preserveBlocks: true });
    assert.equal(parsed.entities.length, 1);
    assert.deepEqual(parsed.layouts.map(l => [l.name, l.entities[0]?.start.x, l.viewports.length]),
        [['Layout1', 40, 1], ['Layout2', 80, 1]]);
    assert.equal(parseDxf(input).layouts, undefined);
});

test('edita só no papel; desfazer/refazer e reabrir .traco mantêm folhas e Modelo', async () => {
    const parsed = parseDxf(input, { includeLayouts: true });
    const doc = ensureEntityIds({ ...createDocument(), ...parsed });
    const editor = Object.assign(Object.create(Editor.prototype), {
        activeLayout: 'Layout1', history: new History(doc), selection: new Set(),
        invalidate() {}, onChange() {},
    });
    const original = editor.doc.entities[0];
    editor.commit('apagar', { ...editor.doc, entities: [] });
    assert.equal(editor.doc.entities.length, 0);
    assert.strictEqual(editor.history.present.entities, doc.entities);
    editor.undo();
    assert.equal(editor.doc.entities[0], original);
    editor.redo();
    const whole = editor.history.present;
    const restored = tracoToDocument(documentToTraco(whole)).doc;
    assert.equal(restored.layouts[0].entities.length, 0);
    assert.equal(restored.layouts[1].entities.length, 1);
    assert.equal(restored.entities.length, 1);
    assert.deepEqual(serializeDocument(restored).layouts, restored.layouts);
    assert.throws(() => writeDxf(whole), /\.traco/);
    await assert.rejects(documentToDwg(whole), /\.traco/);
});

test('janela projeta o centro e a escala salvos; câmera oblíqua não simula planta', () => {
    const paper = new Viewport();
    const v = { direction: { x: 0, y: 0, z: 1 }, target: { x: 100, y: 10 },
        viewCenter: { x: 10, y: 5 }, center: { x: 20, y: 30 }, width: 80, height: 40, viewHeight: 20, twist: 0 };
    const { projection } = paperProjection(paper, v);
    assert.deepEqual(projection.worldToScreen({ x: 110, y: 15 }), paper.worldToScreen(v.center));
    assert.equal(projection.scale, paper.scale * 2);
    assert.equal(paperProjection(paper, { ...v, direction: { x: 1, y: 0, z: 1 } }), null);
});

test('recuperação em 2D exige mais curvas, mesma unidade e preservação das folhas, vistas e cotas', async () => {
    const { acceptDwgProjection } = await import('../src/cad/dwg.js');
    const original = { units: 'mm', entities: [{type:'line'}, {type:'dimension'}] };
    const sheets = [{ name:'A', entities: [], viewports:[{id:2}] }];
    const converted = { ...original, entities: [...original.entities, {type:'circle'}], layouts: sheets };
    assert.equal(acceptDwgProjection(original, sheets, converted), true);
    assert.equal(acceptDwgProjection(original, sheets, { ...converted, units:'in' }), false);
    assert.equal(acceptDwgProjection(original, sheets, { ...converted, layouts:[] }), false);
    assert.equal(acceptDwgProjection(original, sheets, { ...converted, layouts:[{...sheets[0], viewports:[]}] }), false);
    assert.equal(acceptDwgProjection(original, sheets, { ...converted, entities:[{type:'line'}, {type:'circle'}] }), false);
    assert.equal(acceptDwgProjection(original, sheets, { ...converted, entities:original.entities }), false);
});
