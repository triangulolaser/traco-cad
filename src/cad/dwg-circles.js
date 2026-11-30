import { planarDwgProfile } from './dwg-planar.js';

// Narrow ASM subset for full circular XY edges in the DWG's modeler data.
// Unknown records/tags, ambiguous bodies and unsupported transforms fall back to DXF.
const signature = new TextEncoder().encode('ASM BinaryFile4');
const limit = 8 * 1024 * 1024;
const near = (a, b, epsilon = 1e-7) => Math.abs(a - b) <= epsilon;

export function readAsmCircles(section, onProfile = null) {
    if (!section?.length || section.length > limit) return [];
    const offset = section.findIndex((tag, i) => tag === signature[0] &&
        signature.every((byte, j) => section[i + j] === byte));
    if (offset < 0 || section.subarray(offset + signature.length).some((tag, i, tail) =>
        tag === signature[0] && signature.every((byte, j) => tail[i + j] === byte))) return [];
    const data = new DataView(section.buffer, section.byteOffset, section.byteLength);
    let pos = offset + signature.length;
    const byte = () => data.getUint8(pos++);
    const int = () => { const n = data.getInt32(pos, true); pos += 4; return n; };
    const double = () => { const n = data.getFloat64(pos, true); pos += 8; return n; };
    const decoder = new TextDecoder();
    const str = n => {
        if (n < 0 || n > section.length - pos) throw new RangeError('ASM string');
        const s = decoder.decode(section.subarray(pos, pos + n));
        pos += n;
        return s;
    };
    try {
        if (int() !== 22300) return [];
        int(); int(); int();
        for (let i = 0; i < 3; i++) {
            if (byte() !== 7) return [];
            str(byte());
        }
        for (let i = 0; i < 3; i++) {
            if (byte() !== 6 || !Number.isFinite(double())) return [];
        }
        const records = [];
        let record = [], name = [];
        while (records.length < 50000) {
            const tag = byte();
            if (tag === 13 || tag === 14) {
                name.push(str(byte()));
                if (tag === 13) {
                    const type = name.join('-');
                    if (type === 'End-of-ASM-data') break;
                    record.push(type);
                    name = [];
                }
            } else if (tag === 17) {
                records.push(record);
                record = [];
            } else if (tag === 4 || tag === 12 || tag === 21) record.push(int());
            else if (tag === 6 || tag === 23) record.push(double());
            else if (tag === 7) record.push(str(byte()));
            else if (tag === 18) record.push(str(int()));
            else if (tag === 10 || tag === 11) record.push(tag === 10);
            else if (tag === 19 || tag === 20) record.push([double(), double(), double()]);
            else return [];
        }
        if (records.length === 50000 || record.length) return [];
        const bodies = records.filter(r => r[0] === 'body');
        if (bodies.length !== 1) return [];
        const transform = records[bodies[0][6]];
        if (!transform || transform[0] !== 'transform' || transform[7] !== 1 ||
            [3, 4, 5].some((i, axis) => !Array.isArray(transform[i]) ||
                transform[i].some((v, j) => v !== Number(axis === j))) ||
            !Array.isArray(transform[6]) || !transform[6].every(Number.isFinite)) return [];
        const [dx, dy] = transform[6];
        const circles = [];
        for (const edge of records) {
            if (edge[0] !== 'edge' || edge[4] !== edge[6] || !near(Math.abs(edge[7] - edge[5]), 2 * Math.PI)) continue;
            const curve = records[edge[9]];
            if (curve?.[0] !== 'ellipse-curve' || curve[7] !== 1 ||
                ![4, 5, 6].every(i => Array.isArray(curve[i]) && curve[i].every(Number.isFinite))) continue;
            const [nx, ny, nz] = curve[5];
            if (!near(nx, 0) || !near(ny, 0) || !near(Math.abs(nz), 1) || !near(curve[6][2], 0)) continue;
            const x = curve[4][0] + dx, y = curve[4][1] + dy, radius = Math.hypot(...curve[6]);
            if (![x, y, radius].every(Number.isFinite) || radius <= 1e-6) continue;
            if (!circles.some(c => near(c.x, x) && near(c.y, y) && near(c.radius, radius))) circles.push({ x, y, radius });
            if (circles.length > 512) return [];
        }
        if (onProfile) onProfile(planarDwgProfile(records, circles, dx, dy));
        return circles;
    } catch {
        return [];
    }
}

const lineKey = e => JSON.stringify([e.layer, [e.start, e.end].map(p => [p.x, p.y].join(',')).sort()]);

function onChord(p, a, b, epsilon) {
    const dx = b.x - a.x, dy = b.y - a.y;
    const length = Math.hypot(dx, dy);
    if (length <= epsilon) return false;
    const x = p.x - a.x, y = p.y - a.y;
    const along = (x * dx + y * dy) / length;
    return along >= -epsilon && along <= length + epsilon &&
        Math.abs(x * dy - y * dx) <= epsilon * length;
}

export function restoreDwgCircles(native, converted, circles) {
    if (!circles.length || converted.length * circles.length > 2_000_000) return converted;
    const protectedLines = new Set(native.filter(e => e.type === 'line').map(lineKey));
    const recoveryLines = converted.filter(e => e.type === 'line' && !protectedLines.has(lineKey(e)));
    const removed = new Set(), added = [];
    for (const { x, y, radius } of circles) {
        const epsilon = Math.max(radius * 1e-7, 1e-7);
        const onCircle = p => near(Math.hypot(p.x - x, p.y - y), radius, epsilon);
        const byLayer = new Map();
        for (const e of recoveryLines) {
            if (!onCircle(e.start) || !onCircle(e.end)) continue;
            if (!byLayer.has(e.layer)) byLayer.set(e.layer, []);
            byLayer.get(e.layer).push(e);
        }
        for (const [layer, lines] of byLayer) {
            if (lines.length > 1024) continue;
            const vertices = [];
            const index = p => {
                const i = vertices.findIndex(q => Math.hypot(q.x - p.x, q.y - p.y) <= epsilon);
                return i >= 0 ? i : vertices.push(p) - 1;
            };
            const pairs = new Set(lines.map(e => [index(e.start), index(e.end)].sort((a,b) => a-b).join(',')));
            if (vertices.length < 3 || vertices.length > 256) continue;
            const angles = vertices.map(p => Math.atan2(p.y - y, p.x - x));
            const order = angles.map((_, i) => i).sort((a,b) => angles[a] - angles[b]);
            if (!order.every((a, i) => {
                const b = order[(i + 1) % order.length];
                const gap = (angles[b] - angles[a] + 2 * Math.PI) % (2 * Math.PI);
                return gap < Math.PI && pairs.has([a,b].sort((c,d) => c-d).join(','));
            })) continue;
            lines.forEach(e => removed.add(e));
            // The converter can emit the same facet as a full chord and as split edges.
            const sides = order.map((a, i) => [vertices[a], vertices[order[(i + 1) % order.length]]]);
            for (const e of recoveryLines) {
                if (e.layer !== layer || removed.has(e) ||
                    Math.hypot(e.start.x - x, e.start.y - y) > radius + epsilon ||
                    Math.hypot(e.end.x - x, e.end.y - y) > radius + epsilon) continue;
                if (sides.some(([a, b]) => onChord(e.start, a, b, epsilon) &&
                    onChord(e.end, a, b, epsilon))) removed.add(e);
            }
            const { start, end, ...style } = lines[0];
            if (!converted.some(e => e.type === 'circle' && e.layer === layer && near(e.radius, radius, epsilon) &&
                Math.hypot(e.center.x - x, e.center.y - y) <= epsilon)) {
                added.push({ ...style, type: 'circle', center: { x, y }, radius });
            }
        }
    }
    return removed.size ? [...converted.filter(e => !removed.has(e)), ...added] : converted;
}
