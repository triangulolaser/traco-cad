import test from 'node:test';
import assert from 'node:assert/strict';
import { Viewport } from '../src/cad/viewport.js';
import { Renderer } from '../src/cad/renderer.js';
import { buildViewProjMatrix3x3 } from '../src/cad/renderer-webgl.js';
import { hatchPath } from '../src/cad/hatch.js';
import { openTextEditorModal, inlineTextGeometry, untwistedView, closeTextEditorModal } from '../src/cad/text-editor.js';

const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);
const closePt = (a, b, eps = 1e-6) => { close(a.x, b.x, eps); close(a.y, b.y, eps); };

test('vista girada: tela↔mundo é inversa, giro mantém o pivô e caixa visível cobre os cantos', () => {
    const v = new Viewport(800, 600);
    v.pan(30, -12); v.zoomAt({ x: 100, y: 80 }, 2.5);
    const pivot = { x: 12, y: -7 };
    const before = v.worldToScreen(pivot);
    v.setRotation(Math.PI / 2, pivot);
    closePt(v.worldToScreen(pivot), before);
    const p = { x: 3.25, y: 41 };
    closePt(v.screenToWorld(v.worldToScreen(p)), p);
    // Direção a 90° no mundo aparece na horizontal, da esquerda para a direita.
    const a = v.worldToScreen(pivot), b = v.worldToScreen({ x: pivot.x, y: pivot.y + 10 });
    close(a.y, b.y); assert.ok(b.x > a.x);
    close(v.screenAngle(Math.PI / 2), 0);
    const box = v.visibleBox();
    for (const s of [{ x: 0, y: 0 }, { x: 800, y: 0 }, { x: 0, y: 600 }, { x: 800, y: 600 }]) {
        const w = v.screenToWorld(s);
        assert.ok(w.x >= box.minX - 1e-9 && w.x <= box.maxX + 1e-9 && w.y >= box.minY - 1e-9 && w.y <= box.maxY + 1e-9);
    }
    v.centerOn({ x: 5, y: 5 });
    closePt(v.worldToScreen({ x: 5, y: 5 }), { x: 400, y: 300 });
});

test('sem giro, a vista continua com a mesma conta de antes', () => {
    const v = new Viewport(800, 600);
    v.zoomAt({ x: 10, y: 10 }, 3);
    const p = { x: 7, y: -2 };
    assert.deepEqual(v.worldToScreen(p), { x: p.x * v.scale + v.originX, y: -p.y * v.scale + v.originY });
    assert.equal(v.screenAngle(0.5), -0.5);
});

test('caixa de edição fica na horizontal quando a vista gira junto com o texto', () => {
    const v = new Viewport(800, 600);
    v.setRotation(Math.PI / 2, { x: 0, y: 0 });
    const g = inlineTextGeometry({ position: { x: 1, y: 2 }, height: 3, rotation: 90 }, v, 50, 1);
    close(g.rotation, 0);
    closePt({ x: g.x, y: g.y }, v.worldToScreen({ x: 1, y: 2 }));
});

test('arco acompanha a vista girada no canvas', () => {
    const v = new Viewport(800, 600);
    v.setRotation(Math.PI / 3, { x: 0, y: 0 });
    const calls = [];
    const ctx = new Proxy({}, { get: (_, name) => (...args) => calls.push([name, ...args]) });
    const r = Object.create(Renderer.prototype);
    Object.assign(r, { ctx, viewport: v });
    const arc = { kind: 'arc', center: { x: 10, y: 5 }, radius: 4, start: 0.2, end: 1.4 };
    r.pathCurve(arc);
    const [, cx, cy, rad, sa, ea, ccw] = calls.find(c => c[0] === 'arc');
    const c = v.worldToScreen(arc.center);
    close(cx, c.x); close(cy, c.y); close(rad, 4 * v.scale); assert.equal(ccw, true);
    const at = (t) => v.worldToScreen({ x: arc.center.x + Math.cos(t) * 4, y: arc.center.y + Math.sin(t) * 4 });
    closePt({ x: cx + Math.cos(sa) * rad, y: cy + Math.sin(sa) * rad }, at(arc.start));
    closePt({ x: cx + Math.cos(ea) * rad, y: cy + Math.sin(ea) * rad }, at(arc.end));
    const move = calls.find(call => call[0] === 'moveTo');
    closePt({ x: move[1], y: move[2] }, at(arc.start));
});

test('hachura com arco usa os ângulos da vista girada', () => {
    const v = new Viewport(800, 600);
    v.setRotation(Math.PI / 2, { x: 0, y: 0 });
    const calls = [];
    const path = { moveTo: (...a) => calls.push(['moveTo', ...a]), lineTo: (...a) => calls.push(['lineTo', ...a]), arc: (...a) => calls.push(['arc', ...a]), closePath() {} };
    // Meio círculo de (10,0) a (-10,0) por cima (bulge 1) e volta reta.
    hatchPath({ loops: [{ vertices: [{ x: 10, y: 0, bulge: 1 }, { x: -10, y: 0, bulge: 0 }] }] }, (p) => v.worldToScreen(p), path);
    const [, cx, cy, rad, sa, ea] = calls.find(c => c[0] === 'arc');
    closePt({ x: cx + Math.cos(sa) * rad, y: cy + Math.sin(sa) * rad }, v.worldToScreen({ x: 10, y: 0 }));
    closePt({ x: cx + Math.cos(ea) * rad, y: cy + Math.sin(ea) * rad }, v.worldToScreen({ x: -10, y: 0 }));
});

test('matriz WebGL aplica o mesmo giro da vista', () => {
    const v = new Viewport(800, 600);
    v.zoomAt({ x: 300, y: 200 }, 2);
    v.setRotation(0.7, { x: 3, y: 4 });
    const m = buildViewProjMatrix3x3({ width: v.width, height: v.height, scale: v.scale, offsetX: v.originX, offsetY: v.originY, rotation: v.rotation });
    const p = { x: 9, y: -6 };
    const s = v.worldToScreen(p);
    close(m[0] * p.x + m[3] * p.y + m[6], (2 * s.x) / 800 - 1);
    close(m[1] * p.x + m[4] * p.y + m[7], 1 - (2 * s.y) / 600);
});

function mockDom() {
    const docKeydown = new Set();
    function el(tag) {
        const attrs = {}, listeners = {};
        return {
            tagName: tag.toUpperCase(), className: '', value: '', checked: false, style: {}, _listeners: listeners,
            setAttribute(k, v) { attrs[k] = v; }, getAttribute(k) { return attrs[k] ?? null; },
            addEventListener(t, fn) { (listeners[t] ||= []).push(fn); },
            set innerHTML(html) {
                this._els = [];
                for (const m of html.matchAll(/id="([^"]+)"/g)) {
                    const sub = el('div'); sub.id = m[1];
                    const val = html.match(new RegExp(`id="${m[1]}"[^>]*value="([^"]*)"`))?.[1];
                    if (val !== undefined) sub.value = val;
                    if (m[1] === 'cadTextEditorFont') sub.value = 'Liberation Sans';
                    this._els.push(sub);
                }
                for (const m of html.matchAll(/data-action="([^"]+)"/g)) { const b = el('button'); b.setAttribute('data-action', m[1]); this._els.push(b); }
            },
            querySelector(sel) {
                if (sel.startsWith('#')) return this._els?.find(e => e.id === sel.slice(1)) || null;
                const action = sel.match(/data-action="([^"]+)"/)?.[1];
                return action ? this._els?.find(e => e.getAttribute('data-action') === action) || null : null;
            },
            querySelectorAll(sel) {
                const action = sel.match(/data-action="([^"]+)"/)?.[1];
                return action ? this._els?.filter(e => e.getAttribute('data-action') === action) || [] : [];
            },
            append() {}, after() {}, reportValidity: () => true, focus() {}, setSelectionRange() {}, remove() {},
        };
    }
    const prev = globalThis.document;
    globalThis.document = { createElement: el, body: el('body'), addEventListener(t, fn) { if (t === 'keydown') docKeydown.add(fn); }, removeEventListener(t, fn) { docKeydown.delete(fn); } };
    return { restore: () => { globalThis.document = prev; }, press: (init) => [...docKeydown].forEach(fn => fn({ preventDefault() {}, stopPropagation() {}, ...init })) };
}

function fakeEditor(entity) {
    const viewport = new Viewport(800, 600);
    viewport.zoomAt({ x: 250, y: 170 }, 3);
    return {
        stage: { appendChild() {} }, viewport, history: {}, zoomStack: [],
        doc: { layers: [{ name: '0', locked: false, visible: true }], entities: [entity] },
        selection: new Set(), memory: {}, commit(msg, doc) { this.committed = doc; },
        invalidate() {}, onChange() {}, log() {},
    };
}

const vertical = { id: 't1', type: 'text', layer: '0', position: { x: 40, y: 20 }, height: 3.5, rotation: 90, text: 'TEMPORARIA 90°', halign: 'center', valign: 'top' };
const snapshot = (v) => ({ scale: v.scale, originX: v.originX, originY: v.originY, rotation: v.rotation });

test('editar texto vertical gira a vista e Esc devolve a vista original', () => {
    const dom = mockDom();
    try {
        const editor = fakeEditor(vertical);
        const before = snapshot(editor.viewport);
        editor.zoomStack.push({ ...before });
        openTextEditorModal(editor, vertical);
        close(editor.viewport.rotation, Math.PI / 2);
        // Texto na horizontal da tela enquanto edita.
        const a = editor.viewport.worldToScreen(vertical.position);
        const b = editor.viewport.worldToScreen({ x: vertical.position.x, y: vertical.position.y + 10 });
        close(a.y, b.y); assert.ok(b.x > a.x);
        assert.deepEqual(untwistedView(editor), before, 'a aba guarda a vista sem o giro');
        editor.zoomStack.push(snapshot(editor.viewport));
        dom.press({ key: 'Escape' });
        assert.deepEqual(snapshot(editor.viewport), before);
        assert.equal(editor.zoomStack.length, 1, 'zoom feito durante a edição não fica na pilha');
        assert.equal(untwistedView(editor), null);
    } finally { closeTextEditorModal(); dom.restore(); }
});

test('confirmar a edição também devolve a vista original', async () => {
    const dom = mockDom();
    try {
        const editor = fakeEditor(vertical);
        const before = snapshot(editor.viewport);
        const overlay = openTextEditorModal(editor, vertical);
        overlay.querySelector('#cadTextEditorValue').value = 'NOVO';
        const saveBtn = overlay.querySelector('[data-action="save"]');
        await saveBtn._listeners.click.at(-1)({ stopPropagation() {} });
        await new Promise(r => setTimeout(r, 0));
        assert.ok(editor.committed, 'salvou');
        assert.equal(editor.committed.entities[0].rotation, 90);
        assert.deepEqual(snapshot(editor.viewport), before);
    } finally { closeTextEditorModal(); dom.restore(); }
});

test('texto na horizontal não mexe na vista', () => {
    const dom = mockDom();
    try {
        const flat = { ...vertical, rotation: 360 };
        const editor = fakeEditor(flat);
        const before = snapshot(editor.viewport);
        openTextEditorModal(editor, flat);
        assert.deepEqual(snapshot(editor.viewport), before);
        assert.equal(untwistedView(editor), null);
    } finally { closeTextEditorModal(); dom.restore(); }
});

test('trocar de aba no meio da edição não aplica a vista antiga na outra aba', () => {
    const dom = mockDom();
    try {
        const editor = fakeEditor(vertical);
        openTextEditorModal(editor, vertical);
        editor.history = {};
        Object.assign(editor.viewport, { rotation: 0, scale: 9, originX: 1, originY: 2 });
        closeTextEditorModal();
        assert.deepEqual(snapshot(editor.viewport), { scale: 9, originX: 1, originY: 2, rotation: 0 });
    } finally { closeTextEditorModal(); dom.restore(); }
});
