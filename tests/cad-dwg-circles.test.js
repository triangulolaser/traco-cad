import assert from 'node:assert/strict';
import test from 'node:test';
import { readAsmCircles, restoreDwgCircles } from '../src/cad/dwg-circles.js';

const b = (tag, value, fmt) => {
    const buf = Buffer.alloc(fmt === 'int' ? 5 : 9);
    buf[0] = tag;
    if (fmt === 'int') buf.writeInt32LE(value, 1); else buf.writeDoubleLE(value, 1);
    return buf;
};
const ptr = n => b(12, n, 'int');
const int = n => b(4, n, 'int');
const f = n => b(6, n, 'double');
const str = (tag, s) => Buffer.concat([Buffer.from([tag, s.length]), Buffer.from(s)]);
const vec = (tag, ...xyz) => Buffer.concat([Buffer.from([tag]), ...xyz.map(x => f(x).subarray(1))]);
const rec = (name, ...tokens) => [str(13, name), ...tokens, Buffer.from([17])];
const metadata = [ptr(-1), int(-1), ptr(-1)];
function asm({ ratio = 1, end = Math.PI, scale = 1 } = {}) {
    return Buffer.concat([
        Buffer.from('ASM BinaryFile4'), ...[22300, 0, 1, 4].map(x => int(x).subarray(1)),
        ...['fixture', '1', 'date'].map(s => str(7, s)), f(1), f(1e-6), f(1e-10),
        ...rec('body', ...metadata, ptr(-1), ptr(-1), ptr(1)),
        ...rec('transform', ptr(-1), int(-1), vec(20, 1, 0, 0), vec(20, 0, 1, 0),
            vec(20, 0, 0, 1), vec(20, 11, 17, 0), f(scale)),
        ...rec('edge', ...metadata, ptr(7), f(-Math.PI), ptr(7), f(end), ptr(-1), ptr(3)),
        ...rec('ellipse-curve', ...metadata, vec(19, 3, 4, 2), vec(20, 0, 0, -1),
            vec(20, 7.5, 0, 0), f(ratio)),
        ...rec('End-of-ASM-data'),
    ]);
}
test('lê somente círculo completo comprovado pelo ASM e aplica translação do corpo', () => {
    assert.deepEqual(readAsmCircles(asm()), [{ x: 14, y: 21, radius: 7.5 }]);
    for (const data of [asm({ ratio: .7 }), asm({ end: 0 }), asm({ scale: 2 }),
        asm().subarray(0, 120), Buffer.concat([asm(), asm()])]) assert.deepEqual(readAsmCircles(data), []);
});
test('substitui ciclo facetado recuperado sem modificar linha nativa, cotas ou ciclo incompleto', () => {
    const circles = readAsmCircles(asm());
    const points = Array.from({ length: 5 }, (_, i) => ({
        x: 14 + 7.5 * Math.cos(i * 2 * Math.PI / 5),
        y: 21 + 7.5 * Math.sin(i * 2 * Math.PI / 5),
    }));
    const line = (start, end) => ({ type: 'line', layer: '0', start, end });
    const polygon = points.map((p, i) => line(p, points[(i + 1) % points.length]));
    const original = line(points[0], points[2]);
    const dimension = { type: 'dimension' };
    assert.deepEqual(restoreDwgCircles([original], [...polygon, polygon[0], original, dimension], circles),
        [original, dimension, { type: 'circle', layer: '0', center: { x: 14, y: 21 }, radius: 7.5 }]);
    const open = polygon.slice(1);
    assert.equal(restoreDwgCircles([], open, circles), open);
    assert.equal(restoreDwgCircles([], polygon, []), polygon);
});

test('remove subdivisões da mesma corda e mantém linhas nativas, internas e até além do lado', () => {
    const center = {x: 40, y: 20};
    const points = Array.from({length: 5}, (_, i) => ({
        x: center.x + 7.5 * Math.cos(i * 2 * Math.PI / 5),
        y: center.y + 7.5 * Math.sin(i * 2 * Math.PI / 5),
    }));
    const line = (start, end, layer = '0') => ({type: 'line', layer, start, end});
    const sides = points.map((p, i) => line(p, points[(i + 1) % points.length]));
    const a = points[0], b = points[1], mid = {x: (a.x + b.x)/2, y: (a.y + b.y)/2};
    const seam = line(mid, b);
    const native = line(a, mid);
    const internal = line(mid, center);
    const beyond = line(mid, {x: 2*b.x-a.x, y: 2*b.y-a.y});
    const otherLayer = line(mid, b, 'detalhe');
    const result = restoreDwgCircles([native],
        [...sides, native, seam, line(b, mid), internal, beyond, otherLayer],
        [{...center, radius: 7.5}]);
    assert.deepEqual(result, [native, internal, beyond, otherLayer,
        {type:'circle', layer:'0', center, radius:7.5}]);
});
