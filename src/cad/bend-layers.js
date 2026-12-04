// Organização automática de camadas ao abrir planificados vindos do SolidWorks (e similares).
//
// O cliente costuma mandar tudo na camada 0: contorno, linha de dobra, legenda da dobra e marcas de
// centro. Na camada 0 a linha de dobra vira corte. Aqui reconhecemos cada item por sinais que não
// dependem da camada e movemos para DOBRA, LEGENDA e LINHA_CENTRO.
//
// Critérios (conservadores, porque roda sem confirmação):
// - Legenda: texto no padrão "PARA CIMA/PARA BAIXO/UP/DOWN <ângulo>° [R <raio>]".
// - Dobra: linha reta paralela à legenda, a poucas alturas de texto dela, cuja projeção cobre a
//   legenda e cujas pontas NÃO coincidem com pontas de outra entidade. Segmento de contorno sempre
//   encosta ponta com ponta; a linha de dobra só toca o contorno no meio dos lados.
// - Marca de centro: bloco SW_CENTERMARKSYMBOL*.
// Sem legenda, nenhuma linha vira dobra: não adivinhamos.
// Se o desenho já tem entidades numa camada de dobra, não mexemos em dobra/legenda.

import { BYLAYER, createLayer } from './document.js';
import { tr } from './i18n.js';

export const BEND_LAYERS = Object.freeze({
    bend: Object.freeze({ name: 'DOBRA', color: 202, lineType: 'CONTINUOUS', lineWeight: 0 }),
    legend: Object.freeze({ name: 'LEGENDA', color: 7, lineType: 'CONTINUOUS', lineWeight: 30 }),
    center: Object.freeze({ name: 'LINHA_CENTRO', color: 5, lineType: 'CENTERX2', lineWeight: 0 }),
});

// Tipo de linha da entidade de dobra (tracejada), igual ao padrão de camadas usado na produção.
const BEND_ENTITY_LINETYPE = 'HIDDEN';
const EXISTING_BEND_LAYER = /dobra|bend|vinco|fold/i;
const CENTER_MARK_BLOCK = /^SW_CENTERMARK/i;
const ENDPOINT_TOL = 0.01; // mm
const ANGLE_TOL = (2 * Math.PI) / 180;

export function plainText(raw) {
    return String(raw ?? '')
        .replace(/\\[Pp]/g, ' ')
        .replace(/\\U\+00B0/gi, '°')
        .replace(/%%[dD]/g, '°')
        .replace(/\\[A-Za-z][^;\\{}]*;/g, '')
        .replace(/\\[LlOoKk]/g, '')
        .replace(/[{}]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
}

const LEGEND_RE = /^(?:PARA\s+(?:CIMA|BAIXO)|ACIMA|ABAIXO|UP|DOWN)\s+[-+]?\d+(?:[.,]\d+)?\s*[°º](?:\s+R\s*\d+(?:[.,]\d+)?)?\b/i;

export function isBendLegend(entity) {
    return entity?.type === 'text' && LEGEND_RE.test(plainText(entity.text));
}

function segmentOf(entity) {
    if (entity.type === 'line' && entity.start && entity.end) return { a: entity.start, b: entity.end };
    if (entity.type === 'polyline' && !entity.closed && entity.vertices?.length === 2
        && !(entity.vertices[0].bulge)) {
        return { a: entity.vertices[0], b: entity.vertices[1] };
    }
    return null;
}

function endpointsOf(entity) {
    switch (entity.type) {
        case 'line':
            return [entity.start, entity.end];
        case 'polyline': {
            const v = entity.vertices ?? [];
            return entity.closed ? v : v.length ? [v[0], v[v.length - 1], ...v.slice(1, -1)] : [];
        }
        case 'arc': {
            const { center: c, radius: r } = entity;
            const s = entity.start; // radianos
            const e = entity.end;
            if (!c || !Number.isFinite(r) || !Number.isFinite(s) || !Number.isFinite(e)) return [];
            return [{ x: c.x + r * Math.cos(s), y: c.y + r * Math.sin(s) }, { x: c.x + r * Math.cos(e), y: c.y + r * Math.sin(e) }];
        }
        default:
            return [];
    }
}

const key = (p) => `${Math.round(p.x / ENDPOINT_TOL)}:${Math.round(p.y / ENDPOINT_TOL)}`;

function endpointIndex(entities) {
    // Conta quantas entidades têm vértice em cada célula (com vizinhas, para não perder por arredondamento).
    const cells = new Map();
    for (const e of entities) {
        for (const p of endpointsOf(e)) {
            if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
            const k = key(p);
            let set = cells.get(k);
            if (!set) cells.set(k, (set = new Set()));
            set.add(e.id);
        }
    }
    return (p, selfId) => {
        const cx = Math.round(p.x / ENDPOINT_TOL);
        const cy = Math.round(p.y / ENDPOINT_TOL);
        for (let dx = -1; dx <= 1; dx++) {
            for (let dy = -1; dy <= 1; dy++) {
                const set = cells.get(`${cx + dx}:${cy + dy}`);
                if (set) for (const id of set) if (id !== selfId) return true;
            }
        }
        return false;
    };
}

function angleDiff(a, b) {
    let d = Math.abs(a - b) % Math.PI;
    if (d > Math.PI / 2) d = Math.PI - d;
    return d;
}

function matchBendLine(text, candidates, used) {
    const p = text.position;
    if (!p) return null;
    const h = Math.max(Number(text.height) || 2.5, 0.5);
    const textAngle = ((Number(text.rotation) || 0) * Math.PI) / 180;
    const maxDist = 3 * h + 2;
    let best = null;
    for (const c of candidates) {
        if (used.has(c.entity.id)) continue;
        const { a, b } = c.seg;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const len = Math.hypot(dx, dy);
        if (len < 4 * h) continue;
        if (angleDiff(Math.atan2(dy, dx), textAngle) > ANGLE_TOL) continue;
        const t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / (len * len);
        if (t < 0 || t > 1) continue;
        const dist = Math.abs((p.x - a.x) * dy - (p.y - a.y) * dx) / len;
        if (dist > maxDist) continue;
        if (!best || dist < best.dist) best = { entity: c.entity, dist };
    }
    return best?.entity ?? null;
}

function withLayer(doc, spec) {
    if (doc.layers.some((l) => l.name === spec.name)) return doc;
    return { ...doc, layers: [...doc.layers, createLayer(spec.name, spec)] };
}

/**
 * Reconhece dobra, legenda e marca de centro e devolve o documento reorganizado.
 * Retorna { doc, report }; `doc` é o mesmo objeto quando nada muda.
 */
export function organizeBendLayers(doc) {
    const report = { bends: 0, legends: 0, centerMarks: 0, legendsWithoutLine: 0, skippedExistingBendLayer: false };
    const entities = doc?.entities ?? [];
    if (!entities.length) return { doc, report };

    const moves = new Map(); // id -> patch
    const alreadyOrganized = entities.some((e) => e.type !== 'text' && EXISTING_BEND_LAYER.test(e.layer ?? ''));
    report.skippedExistingBendLayer = alreadyOrganized;

    if (!alreadyOrganized) {
        const legends = entities.filter(isBendLegend);
        if (legends.length) {
            const touches = endpointIndex(entities);
            const candidates = [];
            for (const e of entities) {
                const seg = segmentOf(e);
                if (!seg) continue;
                // Ponta encostada em ponta de outra entidade = segmento de contorno, não dobra.
                if (touches(seg.a, e.id) || touches(seg.b, e.id)) continue;
                candidates.push({ entity: e, seg });
            }
            const used = new Set();
            for (const text of legends) {
                moves.set(text.id, { layer: BEND_LAYERS.legend.name, color: BYLAYER });
                report.legends++;
                const line = matchBendLine(text, candidates, used);
                if (!line) {
                    report.legendsWithoutLine++;
                    continue;
                }
                used.add(line.id);
                moves.set(line.id, { layer: BEND_LAYERS.bend.name, color: BYLAYER, lineType: BEND_ENTITY_LINETYPE, lineWeight: undefined });
                report.bends++;
            }
        }
    }

    for (const e of entities) {
        if (e.type === 'insert' && CENTER_MARK_BLOCK.test(e.name ?? '') && e.layer !== BEND_LAYERS.center.name) {
            moves.set(e.id, { layer: BEND_LAYERS.center.name });
            report.centerMarks++;
        }
    }

    if (!moves.size) return { doc, report };

    let next = {
        ...doc,
        entities: entities.map((e) => {
            const patch = moves.get(e.id);
            if (!patch) return e;
            const out = { ...e, ...patch };
            if ('lineWeight' in patch && patch.lineWeight === undefined) delete out.lineWeight;
            delete out._bbox;
            return out;
        }),
    };
    if (report.bends) next = withLayer(next, BEND_LAYERS.bend);
    if (report.legends) next = withLayer(next, BEND_LAYERS.legend);
    if (report.centerMarks) next = withLayer(next, BEND_LAYERS.center);
    return { doc: next, report };
}

export function describeBendLayerReport(report) {
    const parts = [];
    // Cada parte passa pela tradução antes de entrar na frase: o log traduz só o molde externo.
    if (report.bends) parts.push(tr(`${report.bends} linha(s) de dobra → DOBRA`));
    if (report.legends) parts.push(tr(`${report.legends} legenda(s) → LEGENDA`));
    if (report.centerMarks) parts.push(tr(`${report.centerMarks} marca(s) de centro → LINHA_CENTRO`));
    return parts.length ? `Camadas organizadas automaticamente: ${parts.join(', ')}. Ctrl+Z desfaz.` : '';
}
