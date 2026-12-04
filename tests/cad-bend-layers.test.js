import assert from 'node:assert/strict';
import { test } from 'node:test';
import { organizeBendLayers, isBendLegend, plainText, describeBendLayerReport } from '../src/cad/bend-layers.js';

// Planificado típico exportado do SolidWorks: tudo na camada 0.
// Retângulo 1400 x 603 com uma dobra horizontal perto da borda de cima, furos e marcas de centro.
function solidworksFlat({ legend = 'PARA CIMA  90°  R 0.74', withBendLine = true } = {}) {
    const L = -372.9, R = 1027.1, B = 33.74, T = 636.6, BEND_Y = 612.67;
    const entities = [
        ...(withBendLine ? [{ id: 'bend', type: 'line', layer: '0', color: 7, lineType: 'CONTINUOUS', start: { x: R, y: BEND_Y }, end: { x: L, y: BEND_Y } }] : []),
        { id: 'top', type: 'line', layer: '0', color: 7, lineWeight: 25, start: { x: L, y: T }, end: { x: R, y: T } },
        { id: 'bottom', type: 'line', layer: '0', color: 7, lineWeight: 25, start: { x: L, y: B }, end: { x: R, y: B } },
        { id: 'left', type: 'line', layer: '0', color: 7, lineWeight: 25, start: { x: L, y: B }, end: { x: L, y: T } },
        { id: 'right', type: 'line', layer: '0', color: 7, lineWeight: 25, start: { x: R, y: T }, end: { x: R, y: B } },
        { id: 'hole1', type: 'circle', layer: '0', color: 7, center: { x: 977.1, y: 624.85 }, radius: 3.5 },
        { id: 'hole2', type: 'circle', layer: '0', color: 7, center: { x: 877.1, y: 624.85 }, radius: 3.5 },
        { id: 'legend', type: 'text', isMText: true, layer: '0', color: 7, position: { x: 325.68, y: 617.27 }, height: 3.5, rotation: 0, text: legend, attachmentPoint: 2 },
        { id: 'cm1', type: 'insert', name: 'SW_CENTERMARKSYMBOL_0', layer: '0', position: { x: 977.1, y: 624.85 }, scaleX: 1, scaleY: 1, rotation: 0 },
        { id: 'cm2', type: 'insert', name: 'SW_CENTERMARKSYMBOL_1', layer: '0', position: { x: 877.1, y: 624.85 }, scaleX: 1, scaleY: 1, rotation: 0 },
    ];
    const mark = { basePoint: { x: 0, y: 0 }, entities: [
        { type: 'line', layer: '0', color: 0, start: { x: -5, y: 0 }, end: { x: 5, y: 0 } },
        { type: 'line', layer: '0', color: 0, start: { x: 0, y: -5 }, end: { x: 0, y: 5 } },
    ] };
    const blocks = { SW_CENTERMARKSYMBOL_0: mark, SW_CENTERMARKSYMBOL_1: mark };
    return { layers: [{ name: '0', color: 7, visible: true, locked: false, lineType: 'CONTINUOUS', lineWeight: 0 }], blocks, entities, units: 'mm' };
}

const byId = (doc, id) => doc.entities.find((e) => e.id === id);

test('arquivo do SolidWorks: dobra, legenda e marcas de centro vão para as camadas de produção', () => {
    const { doc, report } = organizeBendLayers(solidworksFlat());
    assert.deepEqual({ ...report }, { bends: 1, legends: 1, centerMarks: 2, legendsWithoutLine: 0, skippedExistingBendLayer: false });

    const bend = byId(doc, 'bend');
    assert.equal(bend.layer, 'DOBRA');
    assert.equal(bend.color, 'bylayer');
    assert.equal(bend.lineType, 'HIDDEN');
    assert.equal(byId(doc, 'legend').layer, 'LEGENDA');
    assert.equal(byId(doc, 'cm1').layer, 'LINHA_CENTRO');
    assert.equal(byId(doc, 'cm2').layer, 'LINHA_CENTRO');

    for (const id of ['top', 'bottom', 'left', 'right', 'hole1', 'hole2']) {
        assert.equal(byId(doc, id).layer, '0', `${id} é corte e continua na camada 0`);
    }
    const layers = Object.fromEntries(doc.layers.map((l) => [l.name, l]));
    assert.equal(layers.DOBRA.color, 202);
    assert.equal(layers.LEGENDA.color, 7);
    assert.equal(layers.LINHA_CENTRO.color, 5);
    assert.equal(layers.LINHA_CENTRO.lineType, 'CENTERX2');
    assert.match(describeBendLayerReport(report), /1 linha\(s\) de dobra → DOBRA.*Ctrl\+Z/);
});

test('geometria e texto não são alterados, só camada e estilo', () => {
    const original = solidworksFlat();
    const { doc } = organizeBendLayers(original);
    assert.deepEqual(byId(doc, 'bend').start, byId(original, 'bend').start);
    assert.deepEqual(byId(doc, 'legend').position, byId(original, 'legend').position);
    assert.equal(byId(doc, 'legend').height, 3.5);
    assert.equal(byId(doc, 'legend').text, byId(original, 'legend').text);
    assert.equal(byId(original, 'bend').layer, '0', 'documento original não é mutado');
});

test('segmento do contorno perto da legenda nunca vira dobra', () => {
    // Sem a linha de dobra, a borda de cima (paralela e próxima do texto) é a única candidata.
    const { doc, report } = organizeBendLayers(solidworksFlat({ withBendLine: false }));
    assert.equal(report.bends, 0);
    assert.equal(report.legendsWithoutLine, 1);
    assert.equal(byId(doc, 'top').layer, '0');
    assert.equal(byId(doc, 'legend').layer, 'LEGENDA');
});

test('desenho sem legenda de dobra não tem linhas movidas', () => {
    const src = solidworksFlat({ legend: 'TAMPA 2 PEÇAS' });
    const { doc, report } = organizeBendLayers(src);
    assert.equal(report.bends, 0);
    assert.equal(byId(doc, 'bend').layer, '0');
    assert.equal(report.centerMarks, 2);
});

test('arquivo já organizado com camada de dobra não é mexido', () => {
    const src = solidworksFlat();
    src.entities[0] = { ...src.entities[0], layer: 'DOBRA' };
    const { doc, report } = organizeBendLayers(src);
    assert.equal(report.skippedExistingBendLayer, true);
    assert.equal(report.bends, 0);
    assert.equal(byId(doc, 'legend').layer, '0');
});

test('documento sem nada a organizar volta o mesmo objeto', () => {
    const src = { layers: [], entities: [{ id: 'a', type: 'line', layer: '0', start: { x: 0, y: 0 }, end: { x: 10, y: 0 } }] };
    assert.equal(organizeBendLayers(src).doc, src);
});

test('reconhece variações de legenda do SolidWorks', () => {
    for (const text of ['PARA CIMA 90° R 1', 'PARA BAIXO  45.5°  R 2,5', 'UP 90.00° R 1.00', 'DOWN 90%%d R 1', '{\\fArial|b0;PARA CIMA  90\\U+00B0  R 0.74}']) {
        assert.ok(isBendLegend({ type: 'text', text }), `${text} → ${plainText(text)}`);
    }
    for (const text of ['ITEM 7', 'CHAPA 1.5MM', 'PARA CIMA', '90° R 1']) {
        assert.ok(!isBendLegend({ type: 'text', text }), text);
    }
});

test('abrir DXF no editor organiza as camadas num passo de histórico; desfazer volta ao arquivo do cliente', async () => {
    const { writeDxf } = await import('../src/cad/dxf.js');
    const { History } = await import('../src/cad/document.js');
    const { Editor } = await import('../src/cad/editor.js');
    const logs = [];
    const editor = {
        history: null,
        get doc() { return this.history.present; },
        loadDocument(d) { this.history = new History(d); },
        commit(label, d) { this.history.commit(label, d); return d; },
        log: (msg, level) => logs.push([level, msg]),
        resize() {}, zoomExtents() {}, viewport: { setView: () => false },
        autoOrganizeBendLayers: Editor.prototype.autoOrganizeBendLayers,
    };
    await Editor.prototype.importDxfText.call(editor, writeDxf(solidworksFlat()), 'cliente.dxf');
    assert.ok(editor.history, JSON.stringify(logs));

    const layerOfText = (doc, re) => doc.entities.find((e) => e.type === 'text' && re.test(e.text)).layer;
    const bendLine = (doc) => doc.entities.find((e) => e.type === 'line' && Math.abs(e.start.y - 612.67) < 0.01);
    assert.equal(bendLine(editor.doc).layer, 'DOBRA');
    assert.equal(layerOfText(editor.doc, /PARA CIMA/), 'LEGENDA');
    assert.ok(logs.some(([, m]) => /Camadas organizadas automaticamente/.test(m)));

    editor.history.undo();
    assert.equal(bendLine(editor.doc).layer, '0');
    assert.equal(layerOfText(editor.doc, /PARA CIMA/), '0');
});

test('aviso de organização sai traduzido em inglês', async () => {
    const { setLocale, tr } = await import('../src/cad/i18n.js');
    try {
        setLocale('en');
        const msg = tr(describeBendLayerReport({ bends: 1, legends: 1, centerMarks: 14 }));
        assert.equal(msg, 'Layers organized automatically: 1 bend line(s) → DOBRA, 1 bend note(s) → LEGENDA, 14 center mark(s) → LINHA_CENTRO. Ctrl+Z undoes it.');
    } finally {
        setLocale('pt-BR');
    }
});
