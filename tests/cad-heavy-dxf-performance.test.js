// DXF pesado (logo/texto explodido em dezenas de milhares de micro-arcos) nos mini PCs dos vendedores:
// leitura linear, quadro com caneta contínua e quadro rápido durante pan/zoom.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDxf, writeDxf } from '../src/cad/dxf.js';
import { Renderer, sortByDrawOrder, drawOrderRank, ARC_CHORD_SAGITTA_PX } from '../src/cad/renderer.js';
import { Viewport } from '../src/cad/viewport.js';
import { createDocument, ensureEntityIds } from '../src/cad/document.js';
import '../src/cad/extra-entities.js';

// Cadeia contínua de micro-arcos (como o contorno de uma letra vetorizada).
function microArcChain(count, { radius = 0.5, sweepDeg = 3, cx = 0, cy = 0 } = {}) {
    const entities = [];
    let angle = 0;
    const step = (sweepDeg * Math.PI) / 180;
    for (let i = 0; i < count; i++) {
        entities.push({ id: `a${i}`, type: 'arc', layer: '0', color: 'bylayer', center: { x: cx, y: cy }, radius, start: angle, end: angle + step });
        angle += step;
    }
    return entities;
}

function heavyDxf(count) {
    const doc = { ...createDocument(), entities: microArcChain(count) };
    return writeDxf(doc);
}

function recordingCanvas() {
    const calls = { moveTo: 0, lineTo: 0, arc: 0, stroke: 0, drawImage: 0, fillRect: 0 };
    const ctx = new Proxy({}, {
        get(target, prop) {
            if (prop in target) return target[prop];
            if (prop in calls) return () => { calls[prop] += 1; };
            if (prop === 'measureText') return () => ({ width: 10 });
            if (prop === 'getImageData') return undefined;
            return () => {};
        },
        set(target, prop, value) { target[prop] = value; return true; },
    });
    return { canvas: { width: 800, height: 600, style: {}, getContext: () => ctx }, calls };
}

test('parseDxf: leitura linear dá o mesmo resultado com LF, CRLF, CR e mistura', () => {
    const lf = heavyDxf(200);
    const base = JSON.stringify(parseDxf(lf, { includeLayouts: true }));
    const variants = {
        crlf: lf.replace(/\n/g, '\r\n'),
        cr: lf.replace(/\n/g, '\r'),
        mixed: lf.split('\n').map((line, i) => line + (i % 3 === 0 ? '\r\n' : i % 3 === 1 ? '\n' : '\r')).join(''),
        semQuebraFinal: lf.replace(/\n+$/, ''),
        espacos: lf.split('\n').map((line) => `  ${line} `).join('\n'),
    };
    for (const [name, text] of Object.entries(variants)) {
        assert.equal(JSON.stringify(parseDxf(text, { includeLayouts: true })), base, name);
    }
});

test('parseDxf: par com código inválido é descartado sem desalinhar os seguintes', () => {
    const text = heavyDxf(3).replace('0\nENTITIES', '0\nENTITIES\nxx\nlixo');
    const doc = parseDxf(text);
    assert.equal(doc.entities.filter((e) => e.type === 'arc').length, 3);
});

test('parseDxf: 60 mil micro-arcos abrem sem estourar o orçamento', () => {
    const text = heavyDxf(60000);
    const started = performance.now();
    const doc = parseDxf(text, { preserveBlocks: true, preserveDimensions: true, dimensionColor: 1, includeLayouts: true });
    const elapsed = performance.now() - started;
    assert.equal(doc.entities.length, 60000);
    // Orçamento folgado para CI compartilhado; antes da leitura linear passava de 2x isso no mesmo host.
    assert.ok(elapsed < 4000, `parse levou ${elapsed.toFixed(0)} ms`);
    // Round-trip: geometria preservada.
    const again = parseDxf(writeDxf({ ...createDocument(), entities: doc.entities }));
    assert.equal(again.entities.length, 60000);
    assert.ok(Math.abs(again.entities[123].radius - 0.5) < 1e-9);
});

test('sortByDrawOrder: segue a ordem do documento e é estável', () => {
    const doc = ensureEntityIds({ ...createDocument(), entities: microArcChain(50) });
    const rank = drawOrderRank(doc);
    const shuffled = doc.entities.map((e, i) => [e, i]).sort(() => Math.random() - 0.5);
    sortByDrawOrder(shuffled, rank);
    assert.deepEqual(shuffled.map(([e]) => e.id), doc.entities.map((e) => e.id));
    const ghost = { id: 'fora-do-doc' };
    const ties = [[ghost, 'a'], [{ id: 'fora-2' }, 'b'], [ghost, 'c']];
    sortByDrawOrder(ties, rank);
    assert.deepEqual(ties.map(([, tag]) => tag), ['a', 'b', 'c']);
});

test('quadro: micro-arcos encadeados viram um subcaminho e cordas abaixo da flecha visível', () => {
    const doc = ensureEntityIds({ ...createDocument(), entities: microArcChain(120) });
    const { canvas, calls } = recordingCanvas();
    const viewport = new Viewport(800, 600);
    viewport.scale = 40; // raio 0,5 mm = 20 px; arco de 3° tem flecha ~0,007 px
    viewport.originX = 400;
    viewport.originY = 300;
    const renderer = new Renderer(canvas, viewport);
    renderer.draw({ doc: ensureEntityIds(createDocument()), selection: new Set(), preview: [], hover: null });
    const baseMoves = calls.moveTo; // eixos e moldura
    const baseLines = calls.lineTo;
    renderer.draw({ doc, selection: new Set(), preview: [], hover: null });
    calls.moveTo -= baseMoves * 2;
    calls.lineTo -= baseLines * 2;
    assert.equal(calls.moveTo, 1, `cadeia contínua deveria ter um só moveTo, teve ${calls.moveTo}`);
    assert.equal(calls.arc, 0, 'flecha sub-pixel desenha corda');
    assert.equal(calls.lineTo, 120);
    assert.ok(ARC_CHORD_SAGITTA_PX <= 0.5);
});

test('quadro: arco com flecha visível continua arco de verdade', () => {
    const doc = ensureEntityIds({ ...createDocument(), entities: [{ id: 'g', type: 'arc', layer: '0', center: { x: 0, y: 0 }, radius: 10, start: 0, end: Math.PI / 2 }] });
    const { canvas, calls } = recordingCanvas();
    const viewport = new Viewport(800, 600);
    const renderer = new Renderer(canvas, viewport);
    renderer.draw({ doc, selection: new Set(), preview: [], hover: null });
    assert.equal(calls.arc, 1);
});

test('quadro rápido: copia a cena salva com a transformação da nova vista e recusa quando mudou o conteúdo', () => {
    const doc = ensureEntityIds({ ...createDocument(), entities: microArcChain(10) });
    const { canvas, calls } = recordingCanvas();
    const viewport = new Viewport(800, 600);
    const renderer = new Renderer(canvas, viewport);
    const state = { doc, selection: new Set(), preview: [], hover: null, quickView: true };
    // Sem cena salva (desenho leve ou primeira vez): redesenha tudo.
    renderer.draw(state);
    assert.equal(renderer.lastDrawQuick, false);
    let transform = null;
    const snapCtxCanvas = { width: 800, height: 600 };
    renderer.sceneSnapshot = { canvas: snapCtxCanvas, doc, entities: doc.entities, scale: viewport.scale, originX: viewport.originX, originY: viewport.originY, key: renderer.sceneSnapshotKey(state) };
    let lastTransform = null;
    renderer.sceneCtx.setTransform = (...args) => { lastTransform = args; };
    renderer.sceneCtx.drawImage = () => { calls.drawImage += 1; transform = lastTransform; };
    viewport.zoomAt({ x: 200, y: 100 }, 1.15);
    viewport.pan(30, -10);
    const before = calls.drawImage;
    renderer.draw(state);
    assert.equal(renderer.lastDrawQuick, true);
    assert.equal(calls.drawImage, before + 1);
    // A mesma transformação leva um ponto do mundo para a mesma posição de tela.
    const [k, , , , dx, dy] = transform;
    const world = { x: 12.3, y: -4.5 };
    const old = { x: world.x * renderer.sceneSnapshot.scale + renderer.sceneSnapshot.originX, y: -world.y * renderer.sceneSnapshot.scale + renderer.sceneSnapshot.originY };
    const now = viewport.worldToScreen(world);
    assert.ok(Math.abs(old.x * k + dx - now.x) < 1e-9 && Math.abs(old.y * k + dy - now.y) < 1e-9);
    const inject = () => { renderer.sceneSnapshot = { canvas: snapCtxCanvas, doc, entities: doc.entities, scale: viewport.scale, originX: viewport.originX, originY: viewport.originY, key: renderer.sceneSnapshotKey(state) }; };
    // Seleção mudou: a cópia ficaria errada, então redesenha.
    inject();
    renderer.draw({ ...state, selection: new Set(['a1']) });
    assert.equal(renderer.lastDrawQuick, false);
    // Documento novo (commit): redesenha.
    inject();
    renderer.draw({ ...state, doc: { ...doc, entities: [...doc.entities] } });
    assert.equal(renderer.lastDrawQuick, false);
    // Zoom grande demais para esticar a cópia: redesenha.
    renderer.sceneSnapshot = { canvas: snapCtxCanvas, doc, entities: doc.entities, scale: viewport.scale / 10, originX: 0, originY: 0, key: renderer.sceneSnapshotKey(state) };
    renderer.draw(state);
    assert.equal(renderer.lastDrawQuick, false);
});
