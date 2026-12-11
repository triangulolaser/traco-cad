import { paperProjection } from './layouts.js';
import {canvasFont,fontEm,LINE_SPACING} from './fonts.js';
import {expandInsert} from './blocks.js';
import { tr } from './i18n.js';
// Renderer Canvas 2D do CAD.

import { entityColor, visibleEntities, LINETYPES, layerOf, getDocumentSpatialIndex, isEntityShown } from './document.js';
import { dimensionGeometry } from './dimensions.js';
import { ellipseSamples, ellipseIsFull, imageCorners, imageVisibleCorners } from './extra-entities.js';
import { sampleSpline } from './splines.js';
import { hatchPath, hatchBox, hatchFamilies, forEachPatternPiece } from './hatch.js';
import { ensureSplineGeometry } from './extra-entities.js';

const imageCache = new Map();
function loadImage(src, onReady) {
    if (imageCache.has(src)) return imageCache.get(src);
    const img = new Image();
    img.onload = () => onReady?.();
    img.src = src;
    imageCache.set(src, img);
    return img;
}
import { entityCurves, polylineCurves, entityBox, boxesIntersect, polar, curveEndpoints, curveMidpoint, curveQuadrants, pointInBox } from './geometry.js';
import { getEntityGrips, gripsVisible } from './grips.js';
import { selectionMeasure } from './selection-measure.js';
import { dashClipFor, pathDashedArc, pathDashedSegment, strokeDashedEllipse, strokeDashedPolyline } from './dash-clip.js';
import { WebGL2CadSurface } from './renderer-webgl.js';

export { WebGL2CadSurface };

// Posição de cada entidade na lista do documento; a lista muda a cada commit, então o cache segue o array.
const drawOrderRanks = new WeakMap();
// Tolerância em px para considerar a caneta já no início da próxima curva do lote.
const PEN_EPS = 0.01;
// Flecha máxima (px) para desenhar arco como corda reta: invisível em qualquer DPR comum.
export const ARC_CHORD_SAGITTA_PX = 0.25;
// Passo (px) da amostra de luminância da mira com a cena parada.
const CROSSHAIR_SAMPLE_CELL = 4;
// Cena completa acima disto (ms) habilita o quadro rápido por cópia durante pan/zoom.
export const QUICK_VIEW_MIN_SCENE_MS = 28;
const nowMs = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());
export function drawOrderRank(doc) {
    const list = doc?.entities ?? [];
    let rank = drawOrderRanks.get(list);
    if (!rank) {
        rank = new Map();
        for (let i = 0; i < list.length; i++) rank.set(list[i].id, i);
        drawOrderRanks.set(list, rank);
    }
    return rank;
}

// Ordena [entity, ...] pela posição no documento. Com dezenas de milhares de itens, o sort com
// dois Map.get por comparação custava dezenas de ms por quadro; aqui cada item é consultado uma vez
// e a ordenação é numérica (estável: empate mantém a ordem de chegada).
export function sortByDrawOrder(list, rank) {
    const n = list.length;
    if (n < 2) return list;
    if (n > 0x1fffff) {
        list.sort((x, y) => (rank.get(x[0].id) ?? 0) - (rank.get(y[0].id) ?? 0));
        return list;
    }
    const keys = new Float64Array(n);
    for (let i = 0; i < n; i++) keys[i] = (rank.get(list[i][0].id) ?? 0) * 0x200000 + i;
    keys.sort();
    const copy = list.slice();
    for (let i = 0; i < n; i++) list[i] = copy[keys[i] % 0x200000];
    return list;
}

// Mesma regra de ctx.arc: varredura em [0, 2π), com volta completa a partir de 2π.
function arcSweep(start, end) {
    const raw = end - start;
    if (raw >= Math.PI * 2) return Math.PI * 2;
    return ((raw % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
}

export const THEMES = {
    dark: {
        name: 'dark',
        background: '#1c1c1e',
        grid: 'rgba(255,255,255,0.05)',
        gridMajor: 'rgba(255,255,255,0.10)',
        axisX: 'rgba(220,80,80,0.55)',
        axisY: 'rgba(90,200,110,0.55)',
        crosshair: 'rgba(255,255,255,0.55)',
        crosshairX: '#ff3b3b',
        crosshairY: '#2fe05a',
        originX: '#e2564f',
        originY: '#4fc46b',
        selection: '#4da3ff',
        preview: 'rgba(255,255,255,0.75)',
        dimGuide: 'rgba(196,96,96,0.65)',
        offsetAccent: '#4da3ff',
        offsetBand: 'rgba(77,163,255,0.30)',
        rubber: 'rgba(255,255,255,0.6)',
        snap: '#ffd24d',
        snapDim: '#c77dff',
        tracking: '#7fd6a8',
        trackingLine: 'rgba(127,214,168,0.7)',
        windowFill: 'rgba(77,163,255,0.12)',
        windowStroke: '#4da3ff',
        crossingFill: 'rgba(90,200,110,0.12)',
        crossingStroke: '#5ac86e',
        grip: '#4da3ff',
        gripFill: '#1c1c1e',
        text: '#ffffff',
        // Cores de entidade que precisam trocar com o fundo (branco ACI 7 vira preto no claro).
        swap: { '#ffffff': '#ffffff' },
    },
    light: {
        name: 'light',
        background: '#fafafa',
        grid: 'rgba(0,0,0,0.05)',
        gridMajor: 'rgba(0,0,0,0.10)',
        axisX: 'rgba(200,60,60,0.55)',
        axisY: 'rgba(40,150,70,0.55)',
        crosshair: 'rgba(0,0,0,0.6)',
        crosshairX: '#d01010',
        crosshairY: '#079a2c',
        originX: '#c8342c',
        originY: '#1f8f5a',
        selection: '#0a84ff',
        preview: 'rgba(0,0,0,0.7)',
        dimGuide: 'rgba(170,60,60,0.6)',
        offsetAccent: '#1e6fd9',
        offsetBand: 'rgba(30,111,217,0.26)',
        rubber: 'rgba(0,0,0,0.55)',
        snap: '#d99a00',
        snapDim: '#8e2bd6',
        tracking: '#1f8f5a',
        trackingLine: 'rgba(31,143,90,0.7)',
        windowFill: 'rgba(10,132,255,0.10)',
        windowStroke: '#0a84ff',
        crossingFill: 'rgba(40,150,70,0.10)',
        crossingStroke: '#28a05a',
        grip: '#0a84ff',
        gripFill: '#fafafa',
        text: '#111111',
        swap: { '#ffffff': '#1a1a1a', '#ffff00': '#b58a00', '#00ffff': '#0088a8', '#00ff00': '#0f8a3c', '#c0c0c0': '#5a5a5a' },
    },
};

export const THEME = THEMES.dark;

// Base da primeira linha em relação ao ponto de inserção, em pixels.
function textStartY(entity, px, lineCount) {
    const valign = entity.valign ?? (entity.attachmentPoint ? 'top' : 'baseline');
    const totalHeight = px + (lineCount - 1) * px * LINE_SPACING;
    if (valign === 'top') return px;
    if (valign === 'middle') return -totalHeight / 2 + px;
    if (valign === 'bottom') return -totalHeight + px;
    return 0;
}

// Referência horizontal das linhas: o ponto de inserção ou, em MTEXT com largura, a caixa.
function textAnchorX(entity, scale) {
    if (!(entity.boxWidth > 0)) return 0;
    const w = entity.boxWidth * scale;
    const attachCol = ((entity.attachmentPoint || 1) - 1) % 3; // 0: left, 1: center, 2: right
    const boxLeft = attachCol === 0 ? 0 : (attachCol === 1 ? -w / 2 : -w);
    if (entity.halign === 'center') return boxLeft + w / 2;
    if (entity.halign === 'right') return boxLeft + w;
    return boxLeft;
}

// Somente traços opacos podem sobrepor a cena sem duplicar transparência/preenchimento.
export function supportsOverlayHover(entity) {
    return Boolean(entity && ['line', 'circle', 'arc', 'polyline', 'ellipse', 'spline', 'xline', 'ray'].includes(entity.type));
}

export class Renderer {
    constructor(canvas, viewport, { webglCanvas = null, overlayCanvas = null } = {}) {
        this.canvas = canvas;
        this.ctx = canvas.getContext('2d');
        this.sceneCtx = this.ctx;
        this.overlayCanvas = overlayCanvas;
        this.overlayCtx = overlayCanvas?.getContext('2d') ?? null;
        this.viewport = viewport;
        this.dpr = 1;
        this.theme = THEMES.dark;
        this.webglSurface = new WebGL2CadSurface(webglCanvas);
    }

    attachWebGLSurface(webglCanvas) {
        this.webglSurface = new WebGL2CadSurface(webglCanvas);
        return this.webglSurface;
    }

    setTheme(name) {
        this.theme = THEMES[name] ?? THEMES.dark;
    }

    // Ajusta cores de entidade ao fundo (ACI 7 é "cor do primeiro plano" nos CADs).
    entityDisplayColor(hex) {
        const key = String(hex).toLowerCase();
        return this.theme.swap[key] ?? hex;
    }

    resize(width, height, dpr = window.devicePixelRatio || 1) {
        this.dpr = dpr;
        this.canvas.width = Math.round(width * dpr);
        this.canvas.height = Math.round(height * dpr);
        this.canvas.style.width = `${width}px`;
        this.canvas.style.height = `${height}px`;
        if (this.overlayCanvas) {
            this.overlayCanvas.width = this.canvas.width;
            this.overlayCanvas.height = this.canvas.height;
            this.overlayCanvas.style.width = `${width}px`;
            this.overlayCanvas.style.height = `${height}px`;
        }
        this.viewport.resize(width, height);
    }

    // state: { doc, selection:Set, preview:[], rubber:{from,to}, snap:{mode,point}, cursor, window:{a,b,crossing}, showGrid, showCrosshair, hover }
    draw(state, { overlayOnly = false } = {}) {
        let ctx = this.sceneCtx;
        const { viewport } = this;
        this.currentDimStyle = state.dimStyle;
        this.currentDoc=state.doc;
        const isExperimentalLxds = Boolean(
            state.doc?.sourceFormat === 'lxds' ||
            state.doc?.layers?.some((l) => l.name === 'LXDS') ||
            /\.lxds/i.test(state.doc?.name ?? '')
        );
        this.lastDrawQuick = false;
        if ((!overlayOnly || !this.overlayCtx) && state.quickView && this.blitSceneSnapshot(state)) {
            this.sceneVersion = (this.sceneVersion ?? 0) + 1;
            this.lastDrawQuick = true;
        } else if (!overlayOnly || !this.overlayCtx) {
            this.sceneVersion = (this.sceneVersion ?? 0) + 1;
            const sceneStarted = nowMs();
            ctx.save();
            ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
            ctx.fillStyle = this.theme.background;
            ctx.fillRect(0, 0, viewport.width, viewport.height);

            if (isExperimentalLxds) this.drawLxdsBackgroundWatermark();

            if (state.showGrid) this.drawGrid();
            this.drawAxes();
            if (state.layout) this.drawLayoutReferences(state.layout, state.model, ctx);

            const visible = viewport.visibleBox?.() ?? box;
            const spatial = state.doc ? getDocumentSpatialIndex(state.doc) : null;
            const entities = spatial ? spatial.search(visible) : visibleEntities(state.doc);
            const hidden = state.hiddenIds ?? new Set();
            const webglActive = Boolean(this.webglSurface?.isSupported() && state.useWebGL !== false && !state.dashedHover && !state.layout && hidden.size === 0);
            if (webglActive && state.doc) {
                this.webglSurface.renderFrame(state.doc, viewport, {
                    theme: this.theme,
                    displayColorFn: (hex) => this.entityDisplayColor(hex),
                });
            }
            // Camadas fixas: imagens raster, depois vetores, depois hachura/texto/cota, e seleção/hover por cima de tudo
            // (a imagem escaneada não cobre a linha em hover). Dentro de cada camada vale a ordem do documento
            // (DRAWORDER); vetores consecutivos com o mesmo estilo viram um único stroke.
            const images = [];
            const vectors = [];
            const deferred = [];
            const highlighted = [];
            // Estilo de entidade comum (sem seleção/hover/largura constante) só depende de layer,
            // cor, tipo e espessura: com dezenas de milhares de arcos, recalcular objeto e chave
            // por entidade a cada quadro dominava o pan/zoom nos mini PCs.
            const plainStyles = new Map();
            const plainStyle = (entity, layer) => {
                const memo = `${entity.layer}\u0001${typeof entity.color}:${entity.color}\u0001${entity.lineType}\u0001${entity.lineWeight}`;
                let hit = plainStyles.get(memo);
                if (!hit) {
                    const style = this.entityStyle(entity, state, false, false);
                    const lineType = entity.lineType && entity.lineType !== 'bylayer' ? entity.lineType : layer?.lineType ?? 'CONTINUOUS';
                    hit = { style, key: `${style.color}|${style.width}|${lineType}` };
                    plainStyles.set(memo, hit);
                }
                return hit;
            };
            const layerCache = new Map();
            const layerFor = (name) => {
                if (layerCache.has(name)) return layerCache.get(name);
                const found = layerOf(state.doc, name);
                layerCache.set(name, found);
                return found;
            };
            entities.forEach((entity) => {
                if (hidden.has(entity.id)) return;
                const layer = layerFor(entity.layer);
                if (layer && !layer.visible) return;
                const box = entityBox(entity);
                const selected = state.selection.has(entity.id);
                const hovered = state.hover === entity.id && (state.dashedHover || !this.overlayCtx || !supportsOverlayHover(entity));

                // Sub-pixel culling adaptativo no zoom afastado (LOD):
                // Entidades que não estão selecionadas ou em hover e cujo envelope em tela é sub-pixel (<0.4px para vetores, <0.75px para texto)
                // são descartadas para evitar engasgos e saturação da fila de renderização.
                if (!selected && !hovered) {
                    if (entity.type === 'text') {
                        const px = (entity.height || 2.5) * viewport.scale;
                        if (px < 0.75) return;
                    } else if (entity.type === 'point') {
                        const p = entity.position ?? entity.point;
                        if (!p || !pointInBox(p, visible)) return;
                    } else if (entity.type !== 'line') {
                        // Um segmento curto pode fazer parte de um contorno grande.
                        const screenW = (box.maxX - box.minX) * viewport.scale;
                        const screenH = (box.maxY - box.minY) * viewport.scale;
                        if (screenW < 0.4 && screenH < 0.4) return;
                    }
                }

                const type = entity.type;
                // Batching para primitivas vetoriais regulares (linhas, círculos, arcos, polilinhas não selecionadas)
                if (!selected && !hovered && (type === 'line' || type === 'circle' || type === 'arc' || type === 'polyline')) {
                    if (webglActive && !(entity.constantWidth > 0)) return;
                    if (entity.constantWidth > 0) {
                        const style = this.entityStyle(entity, state, false, false);
                        const lineType = entity.lineType && entity.lineType !== 'bylayer' ? entity.lineType : layer?.lineType ?? 'CONTINUOUS';
                        vectors.push([entity, style, `${style.color}|${style.width}|${lineType}`]);
                    } else {
                        const { style, key } = plainStyle(entity, layer);
                        vectors.push([entity, style, key]);
                    }
                    return;
                }
                const style = this.entityStyle(entity, state, selected, hovered);
                if (selected || hovered) {
                    highlighted.push([entity, style]);
                } else if (entity.type === 'image') {
                    images.push([entity, style]);
                } else {
                    deferred.push([entity, style]);
                }
            });
            // O índice espacial devolve na ordem da árvore; a sobreposição segue a ordem do documento (DRAWORDER).
            if (spatial) {
                const rank = drawOrderRank(state.doc);
                for (const list of [images, vectors, deferred, highlighted]) sortByDrawOrder(list, rank);
            }
            images.forEach(([entity, style]) => this.drawEntity(entity, style));

            let batch = null;
            const flush = () => {
                if (!batch) return;
                ctx.save();
                ctx.strokeStyle = batch.color;
                ctx.lineWidth = batch.width;
                ctx.setLineDash(batch.dash ?? []);
                ctx.lineJoin = 'round';
                ctx.lineCap = 'round';
                ctx.beginPath();
                const clip = dashClipFor(batch.dash, viewport, batch.width);
                // Caneta contínua: curvas encadeadas (logo/texto explodido em micro-arcos) viram um
                // só subcaminho, e arcos menores que ~1 px viram corda. Mesmo pixel, fração do custo.
                this.batchPen = clip || viewport.rotation ? null : { x: NaN, y: NaN };
                const curves = batch.curves;
                for (let c = 0; c < curves.length; c++) this.pathCurve(curves[c], clip);
                this.batchPen = null;
                ctx.stroke();
                ctx.restore();
                batch = null;
            };
            for (let i = 0; i < vectors.length; i++) {
                const [, style, key] = vectors[i];
                if (batch && batch.key !== key) flush();
                if (!batch) batch = { key, color: style.color, width: style.width, dash: style.dash, curves: [] };
                const curves = entityCurves(vectors[i][0]);
                for (let c = 0; c < curves.length; c++) batch.curves.push(curves[c]);
            }
            flush();
            deferred.forEach(([entity, style]) => this.drawEntity(entity, style));
            highlighted.forEach(([entity, style]) => this.drawEntity(entity, style));

            ctx.restore();
            this.captureSceneSnapshot(state, nowMs() - sceneStarted);
        }

        // Interação em canvas transparente: o mouse ocioso não repinta o desenho.
        ctx = this.overlayCtx ?? this.sceneCtx;
        this.ctx = ctx;
        ctx.save();
        try {
            ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
            if (this.overlayCtx) ctx.clearRect(0, 0, viewport.width, viewport.height);
            if (this.overlayCtx && state.hover && !state.dashedHover && !state.selection.has(state.hover)) {
                const entity = state.doc.entities.find((item) => item.id === state.hover);
                if (supportsOverlayHover(entity) && isEntityShown(state.doc, entity) && !state.hiddenIds?.has(entity.id)) {
                    this.drawEntity(entity, this.entityStyle(entity, state, false, true));
                }
            }
            // Originais escondidos pelo mover/girar/escalar: tracejados e apagados no lugar, como o fantasma da alça.
            if (state.ghostIds?.size && state.doc) {
                state.doc.entities.forEach((entity) => {
                    if (!state.ghostIds.has(entity.id)) return;
                    if (!isEntityShown(state.doc, entity)) return;
                    this.drawEntity(entity, { color: this.entityDisplayColor(entityColor(entity, state.doc)), width: 1, dashed: true, alpha: 0.45 });
                });
            }

            // Original da entidade sob alça: tracejado e apagado, para ver de onde o traço saiu.
            if (state.gripGhost) {
                const color = this.entityDisplayColor(entityColor(state.gripGhost, state.doc));
                this.drawEntity(state.gripGhost, { color, width: 1, dashed: true, alpha: 0.45 });
            }

            if (state.offsetHint?.band) this.drawOffsetBand(state.offsetHint.band);

            (state.preview ?? []).forEach((entity) => {
                if (entity.offsetPreview) {
                    this.drawEntity(entity, { color: this.theme.offsetAccent, width: 2, dashed: true, alpha: 1 });
                    return;
                }
                const color = entity.rotationGuide ? this.theme.snap : entity.dimGuide ? this.theme.dimGuide : entity.color && entity.color !== 'bylayer' ? this.entityDisplayColor(entityColor(entity, state.doc)) : this.theme.preview;
                this.drawEntity(entity, { color, width: entity.rotationGuide ? 3 : entity.dimGuide ? 1 : 1.2, dashed: false, alpha: 0.9 });
            });

            if (state.offsetHint?.arrows?.length) this.drawOffsetArrows(state.offsetHint.arrows);

            if (gripsVisible(state.selection.size, Boolean(state.commandActive))) state.selection.forEach((id) => {
                let entity = state.doc.entities.find((e) => e.id === id);
                if (state.activeGrip && state.activeGrip.entityId === id) {
                    const previewEntity = (state.preview ?? []).find((e) => e.id === id);
                    if (previewEntity) entity = previewEntity;
                }
                if (entity) this.drawGrips(entity, state.hoverGrip, state.activeGrip);
            });

            if (state.filletGrips?.length) this.drawFilletGrips(state.filletGrips, state.hoverGrip, state.activeGrip);
            if (state.filletLabel) this.drawFilletLabel(state.filletLabel);

            if (state.selection.size === 2 && !state.activeGrip && !state.rubber) {
                const [a, b] = [...state.selection].map((id) => state.doc.entities.find((e) => e.id === id));
                const measure = selectionMeasure(a, b);
                if (measure && measure.distance > 1e-9) this.drawSelectionMeasure(measure);
            }

            this.drawOrigin();

            if (state.tracking) this.drawTracking(state.tracking);
            if (state.rubber) this.drawRubber(state.rubber.from, state.rubber.to);
            if (state.window) this.drawWindow(state.window);
            if (state.centerHint) this.drawCenterHint(state.centerHint);
            if (state.snap) this.drawSnap(state.snap);
            if (state.showCrosshair && state.cursor) this.drawCrosshair(state.cursor, Boolean(state.snap), state.crosshairMode);
            if (state.collaborators && state.collaborators.length > 0) this.drawCollaborators(state.collaborators, state.doc);
            if (isExperimentalLxds) this.drawLxdsHeaderBadge();
            const isCdr = Boolean(state.doc?.sourceFormat === 'cdr' || /\.cdr$/i.test(state.doc?.name ?? ''));
            if (isCdr) this.drawCdrHeaderBadge();
            const isElmt = Boolean(state.doc?.sourceFormat === 'elmt' || /\.elmt$/i.test(state.doc?.name ?? ''));
            if (isElmt) this.drawElmtHeaderBadge();
            const isQet = Boolean(state.doc?.sourceFormat === 'qet' || /\.qet$/i.test(state.doc?.name ?? ''));
            if (isQet) this.drawQetHeaderBadge();
        } finally {
            ctx.restore();
            this.ctx = this.sceneCtx;
        }
    }

    // Pan/zoom em desenho pesado: em vez de retraçar dezenas de milhares de curvas a cada evento,
    // reaproveita a última cena completa (escalada/deslocada) e o editor pede a cena real quando o
    // movimento para. Só liga quando a cena completa passou de QUICK_VIEW_MIN_SCENE_MS, então
    // desenhos leves seguem redesenhando tudo a cada quadro.
    sceneSnapshotKey(state) {
        return [
            this.theme?.name,
            this.dpr,
            this.canvas?.width,
            this.canvas?.height,
            this.viewport.rotation || 0,
            state.selection?.size ?? 0,
            state.hover ?? '',
            state.hiddenIds?.size ?? 0,
            state.showGrid ? 1 : 0,
            state.layout ? 1 : 0,
            state.preview?.length ?? 0,
        ].join('|');
    }

    captureSceneSnapshot(state, elapsedMs) {
        this.lastSceneMs = elapsedMs;
        if (!(elapsedMs >= QUICK_VIEW_MIN_SCENE_MS) || typeof document === 'undefined' || !this.canvas?.width) {
            this.sceneSnapshot = null;
            return;
        }
        let snap = this.sceneSnapshot?.canvas;
        if (!snap) snap = document.createElement('canvas');
        if (snap.width !== this.canvas.width || snap.height !== this.canvas.height) {
            snap.width = this.canvas.width;
            snap.height = this.canvas.height;
        }
        const sctx = snap.getContext('2d');
        if (!sctx) { this.sceneSnapshot = null; return; }
        sctx.setTransform(1, 0, 0, 1, 0, 0);
        sctx.clearRect(0, 0, snap.width, snap.height);
        sctx.drawImage(this.canvas, 0, 0);
        this.sceneSnapshot = {
            canvas: snap,
            doc: state.doc,
            entities: state.doc?.entities,
            scale: this.viewport.scale,
            originX: this.viewport.originX,
            originY: this.viewport.originY,
            key: this.sceneSnapshotKey(state),
        };
    }

    blitSceneSnapshot(state) {
        const snap = this.sceneSnapshot;
        if (!snap || snap.doc !== state.doc || snap.entities !== state.doc?.entities) return false;
        if (snap.key !== this.sceneSnapshotKey(state)) return false;
        const { viewport } = this;
        const k = viewport.scale / snap.scale;
        // Zoom muito diferente do quadro salvo vira borrão ou some: aí vale a cena real.
        if (!(k > 0.25 && k < 4)) return false;
        const ctx = this.sceneCtx;
        const dpr = this.dpr || 1;
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.fillStyle = this.theme.background;
        ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
        const dx = (viewport.originX - snap.originX * k) * dpr;
        const dy = (viewport.originY - snap.originY * k) * dpr;
        ctx.setTransform(k, 0, 0, k, dx, dy);
        ctx.drawImage(snap.canvas, 0, 0);
        ctx.restore();
        return true;
    }

    entityStyle(entity, state, selected, hovered) {
        const layer = layerOf(state.doc, entity.layer);
        const lineType = entity.lineType && entity.lineType !== 'bylayer' ? entity.lineType : layer?.lineType ?? 'CONTINUOUS';
        const lineWeight = entity.lineWeight ?? layer?.lineWeight ?? 0;
        const baseWidth = entity.constantWidth > 0
            ? Math.max(1, entity.constantWidth * this.viewport.scale)
            : (lineWeight > 0 ? Math.max(1, (lineWeight / 100) * 3.2) : 1.2);
        return {
            color: this.entityDisplayColor(entityColor(entity, state.doc)),
            width: selected ? baseWidth + 0.8 : hovered ? baseWidth + 0.6 : baseWidth,
            dashed: selected || Boolean(hovered && state.dashedHover),
            dash: this.dashFor(lineType),
            alpha: 1,
        };
    }

    drawGrid() {
        const { ctx, viewport } = this;
        const spacing = viewport.gridSpacing(60);
        const minor = spacing / 5;
        const box = viewport.visibleBox();
        const drawLines = (step, style) => {
            ctx.strokeStyle = style;
            ctx.lineWidth = 1;
            ctx.beginPath();
            const startX = Math.floor(box.minX / step) * step;
            const startY = Math.floor(box.minY / step) * step;
            const maxLines = 400;
            let count = 0;
            if (viewport.rotation) {
                // Vista girada: a grade acompanha o mundo, então cada linha vai de borda a borda da caixa visível.
                const line = (p, q) => {
                    const a = viewport.worldToScreen(p), b = viewport.worldToScreen(q);
                    ctx.moveTo(a.x, a.y);
                    ctx.lineTo(b.x, b.y);
                };
                for (let x = startX; x <= box.maxX && count < maxLines; x += step, count += 1) line({ x, y: box.minY }, { x, y: box.maxY });
                count = 0;
                for (let y = startY; y <= box.maxY && count < maxLines; y += step, count += 1) line({ x: box.minX, y }, { x: box.maxX, y });
                ctx.stroke();
                return;
            }
            for (let x = startX; x <= box.maxX && count < maxLines; x += step, count += 1) {
                const s = viewport.worldToScreen({ x, y: 0 });
                ctx.moveTo(Math.round(s.x) + 0.5, 0);
                ctx.lineTo(Math.round(s.x) + 0.5, viewport.height);
            }
            count = 0;
            for (let y = startY; y <= box.maxY && count < maxLines; y += step, count += 1) {
                const s = viewport.worldToScreen({ x: 0, y });
                ctx.moveTo(0, Math.round(s.y) + 0.5);
                ctx.lineTo(viewport.width, Math.round(s.y) + 0.5);
            }
            ctx.stroke();
        };
        if (minor * viewport.scale >= 8) drawLines(minor, this.theme.grid);
        drawLines(spacing, this.theme.gridMajor);
    }

    drawAxes() {
        // Desativado: linhas infinitas que cortavam a tela inteira removidas.
        // O ponto 0,0 do desenho é indicado de forma limpa pelo ícone UCS estilo BricsCAD em drawOrigin().
    }

    // Ícone UCS na origem (0,0) do desenho — estilo clássico do BricsCAD (WCS):
    // Eixos ortogonais X (vermelho) e Y (verde) de tamanho fixo em pixels (~54px),
    // com caixa quadrada WCS na origem contendo a marca 'W', e rótulos 'X' e 'Y' nas pontas.
    drawOrigin() {
        const { ctx, viewport } = this;
        const o = viewport.worldToScreen({ x: 0, y: 0 });
        const armLength = 54;
        const boxSize = 12;

        if (o.x < -armLength - 30 || o.y < -armLength - 30 || o.x > viewport.width + armLength + 30 || o.y > viewport.height + armLength + 30) {
            return;
        }

        let ox = Math.round(o.x) + 0.5;
        let oy = Math.round(o.y) + 0.5;

        ctx.save();
        ctx.setLineDash([]);
        if (viewport.rotation) {
            // O ícone gira com a vista para X e Y continuarem apontando os eixos do mundo.
            ctx.translate(o.x, o.y);
            ctx.rotate(-viewport.rotation);
            ox = 0;
            oy = 0;
        }

        const colorX = this.theme.originX || '#e2564f';
        const colorY = this.theme.originY || '#4fc46b';
        const colorBox = this.theme.name === 'dark' ? 'rgba(255, 255, 255, 0.65)' : 'rgba(0, 0, 0, 0.60)';

        // 1. Caixa WCS na origem (situada no primeiro quadrante entre os eixos X e Y)
        ctx.lineWidth = 1;
        ctx.strokeStyle = colorBox;
        ctx.strokeRect(ox, oy - boxSize, boxSize, boxSize);

        // Marcação 'W' (World Coordinate System) centralizada na caixa WCS
        ctx.font = '8px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = colorBox;
        ctx.fillText('W', ox + boxSize / 2, oy - boxSize / 2);

        // 2. Eixo X (vermelho, horizontal para a direita)
        ctx.lineWidth = 1.6;
        ctx.strokeStyle = colorX;
        ctx.beginPath();
        ctx.moveTo(ox, oy);
        ctx.lineTo(ox + armLength, oy);
        ctx.stroke();

        // Rótulo 'X'
        ctx.font = 'bold 11px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = colorX;
        ctx.fillText('X', ox + armLength + 5, oy);

        // 3. Eixo Y (verde, vertical para cima)
        ctx.strokeStyle = colorY;
        ctx.beginPath();
        ctx.moveTo(ox, oy);
        ctx.lineTo(ox, oy - armLength);
        ctx.stroke();

        // Rótulo 'Y'
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        ctx.fillStyle = colorY;
        ctx.fillText('Y', ox, oy - armLength - 4);

        ctx.restore();
    }

    dashFor(lineType) {
        const def = LINETYPES[String(lineType ?? 'CONTINUOUS').toUpperCase()];
        if (!def || def.pattern.length === 0) return [];
        // Padrão em pixels fixos (legível em qualquer zoom), proporcional ao definido.
        const px = this.viewport.scale;
        const unit = Math.min(Math.max(px, 0.35), 1.2);
        return def.pattern.map((v) => Math.max(1.5, Math.abs(v === 0 ? 1.5 : v) * unit));
    }

    drawLayoutReferences(layout, model, ctx) {
        const sheet = this.viewport;
        const oldCtx = this.ctx;
        const oldDoc = this.currentDoc;
        const spatial = getDocumentSpatialIndex(model);
        for (const view of layout.viewports) {
            const hw = view.width / 2, hh = view.height / 2;
            const corners = [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]].map(([x, y]) =>
                sheet.worldToScreen({ x: view.center.x + x, y: view.center.y + y }));
            ctx.save();
            this.ctx = ctx;
            try {
                ctx.beginPath();
                ctx.moveTo(corners[0].x, corners[0].y);
                corners.slice(1).forEach(p => ctx.lineTo(p.x, p.y));
                ctx.closePath();
                ctx.strokeStyle = this.theme.offsetAccent;
                ctx.lineWidth = 1;
                ctx.stroke();
                ctx.clip();
                const mapping = paperProjection(sheet, view);
                if (!mapping) continue;
                this.viewport = mapping.projection;
                this.currentDoc = model;
                for (const entity of spatial.search(this.viewport.visibleBox())) {
                    if (layerOf(model, entity.layer)?.visible === false || view.frozenLayers?.includes(entity.layer)) continue;
                    this.drawEntity(entity, { color: this.entityDisplayColor(entityColor(entity, model)), width: 1 });
                }
            } finally {
                this.viewport = sheet;
                this.currentDoc = oldDoc;
                this.ctx = oldCtx;
                ctx.restore();
            }
        }
    }

    drawEntity(entity, style) {
        const { ctx } = this;
        ctx.save();
        ctx.globalAlpha = style.alpha ?? 1;
        ctx.strokeStyle = style.color;
        ctx.fillStyle = style.color;
        ctx.lineWidth = style.width ?? 1;
        const dash = style.dashed ? [6, 4] : style.dash ?? [];
        const clip = dashClipFor(dash, this.viewport, style.width ?? 1);
        ctx.setLineDash(dash);
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        if(entity.type==='insert'){
            const box = entityBox(entity);
            const screenW = (box.maxX - box.minX) * this.viewport.scale;
            const screenH = (box.maxY - box.minY) * this.viewport.scale;
            if (!style.dashed && screenW < 0.4 && screenH < 0.4) return;
            expandInsert(entity).forEach(child=>{
                const layer=this.currentDoc?layerOf(this.currentDoc,child.layer):null;if(layer?.visible===false)return;
                const color=this.currentDoc?this.entityDisplayColor(entityColor(child,this.currentDoc)):style.color;
                const lineType=child.lineType&&child.lineType!=='bylayer'?child.lineType:layer?.lineType;
                const weight=child.lineWeight??layer?.lineWeight??0;
                this.drawEntity(child,{...style,color,dash:this.dashFor(lineType),width:weight>0?Math.max(1,weight/100*3.2):style.width});
            });
        }
        else if (entity.type === 'point') {
            this.drawPoint(entity, style);
        } else if (entity.type === 'text') {
            this.drawText(entity, style);
        } else if (entity.type === 'dimension') {
            this.drawDimension(entity, style, clip);
        } else if (entity.type === 'ellipse') {
            this.drawEllipse(entity, clip);
        } else if (entity.type === 'spline') {
            this.drawSpline(entity, style, clip);
        } else if (entity.type === 'image') {
            this.drawImage(entity, style);
        } else if (entity.type === 'hatch') {
            this.drawHatch(entity, style);
        } else if (entity.type === 'terminal') {
            this.drawTerminal(entity, style);
        } else {
            ctx.beginPath();
            entityCurves(entity).forEach((curve) => this.pathCurve(curve, clip));
            ctx.stroke();
        }
        ctx.restore();
    }

    // Faixa entre a origem e a prévia do Deslocamento (ver offset-hint.js).
    drawOffsetBand(band) {
        const { ctx, viewport } = this;
        if (!band?.rings?.length) return;
        ctx.save();
        ctx.fillStyle = this.theme.offsetBand;
        ctx.beginPath();
        band.rings.forEach((ring) => {
            ring.forEach((p, i) => {
                const s = viewport.worldToScreen(p);
                if (i === 0) ctx.moveTo(s.x, s.y);
                else ctx.lineTo(s.x, s.y);
            });
            ctx.closePath();
        });
        ctx.fill(band.evenOdd ? 'evenodd' : 'nonzero');
        ctx.restore();
    }

    // Setas de tamanho fixo na tela: cruzam a origem e apontam para o lado da cópia.
    drawOffsetArrows(arrows) {
        const { ctx, viewport } = this;
        ctx.save();
        ctx.strokeStyle = this.theme.offsetAccent;
        ctx.fillStyle = this.theme.offsetAccent;
        ctx.lineWidth = 2.5;
        ctx.lineCap = 'round';
        ctx.setLineDash([]);
        arrows.forEach(({ at, dir }) => {
            const s = viewport.worldToScreen(at);
            // Mundo com Y para cima, tela com Y para baixo.
            const dx = dir.x;
            const dy = -dir.y;
            const tail = { x: s.x - dx * 10, y: s.y - dy * 10 };
            const tip = { x: s.x + dx * 26, y: s.y + dy * 26 };
            const base = { x: s.x + dx * 16, y: s.y + dy * 16 };
            ctx.beginPath();
            ctx.moveTo(tail.x, tail.y);
            ctx.lineTo(base.x, base.y);
            ctx.stroke();
            ctx.beginPath();
            ctx.moveTo(tip.x, tip.y);
            ctx.lineTo(base.x - dy * 6, base.y + dx * 6);
            ctx.lineTo(base.x + dy * 6, base.y - dx * 6);
            ctx.closePath();
            ctx.fill();
        });
        ctx.restore();
    }

    drawPoint(entity, style) {
        const { ctx, viewport } = this;
        const pos = entity.position ?? entity.point;
        if (!pos) return;
        const s = viewport.worldToScreen(pos);
        const size = 4;
        ctx.beginPath();
        ctx.moveTo(s.x - size, s.y);
        ctx.lineTo(s.x + size, s.y);
        ctx.moveTo(s.x, s.y - size);
        ctx.lineTo(s.x, s.y + size);
        ctx.stroke();
    }

    // Com clip (linha tracejada), só o trecho visível vai para o canvas; ver dash-clip.js.
    pathCurve(curve, clip = null) {
        const { ctx, viewport } = this;
        if (viewport.rotation) return this.pathCurveRotated(curve, clip);
        const scale = viewport.scale;
        const ox = viewport.originX;
        const oy = viewport.originY;
        if (curve.kind === 'segment') {
            const ax = curve.a.x * scale + ox;
            const ay = -curve.a.y * scale + oy;
            const bx = curve.b.x * scale + ox;
            const by = -curve.b.y * scale + oy;
            if (clip) {
                pathDashedSegment(ctx, ax, ay, bx, by, clip);
                return;
            }
            const pen = this.batchPen;
            if (pen) {
                if (!(Math.abs(pen.x - ax) < PEN_EPS && Math.abs(pen.y - ay) < PEN_EPS)) ctx.moveTo(ax, ay);
                ctx.lineTo(bx, by);
                pen.x = bx; pen.y = by;
                return;
            }
            ctx.moveTo(ax, ay);
            ctx.lineTo(bx, by);
            return;
        }
        const cx = curve.center.x * scale + ox;
        const cy = -curve.center.y * scale + oy;
        const r = curve.radius * scale;
        if (curve.kind === 'circle') {
            if (clip) {
                pathDashedArc(ctx, cx, cy, r, 0, 1, Math.PI * 2, clip);
                return;
            }
            ctx.moveTo(cx + r, cy);
            ctx.arc(cx, cy, r, 0, Math.PI * 2);
            return;
        }
        if (clip) {
            pathDashedArc(ctx, cx, cy, r, -curve.start, -1, arcSweep(curve.start, curve.end), clip);
            return;
        }
        // Canvas usa Y para baixo: ângulo CCW no mundo vira CW na tela.
        const startX = (curve.center.x + Math.cos(curve.start) * curve.radius) * scale + ox;
        const startY = -(curve.center.y + Math.sin(curve.start) * curve.radius) * scale + oy;
        const pen = this.batchPen;
        if (pen) {
            const endX = (curve.center.x + Math.cos(curve.end) * curve.radius) * scale + ox;
            const endY = -(curve.center.y + Math.sin(curve.end) * curve.radius) * scale + oy;
            if (!(Math.abs(pen.x - startX) < PEN_EPS && Math.abs(pen.y - startY) < PEN_EPS)) ctx.moveTo(startX, startY);
            // Flecha do arco (r·(1−cos(θ/2))) abaixo de ~0,25 px: a corda é o mesmo pixel.
            const sweep = arcSweep(curve.start, curve.end);
            const sagitta = sweep >= Math.PI ? r : r * (1 - Math.cos(sweep / 2));
            if (sagitta < ARC_CHORD_SAGITTA_PX) ctx.lineTo(endX, endY);
            else ctx.arc(cx, cy, r, -curve.start, -curve.end, true);
            pen.x = endX; pen.y = endY;
            return;
        }
        ctx.moveTo(startX, startY);
        ctx.arc(cx, cy, r, -curve.start, -curve.end, true);
    }

    // Mesmo traçado de pathCurve com a vista girada (edição de texto inclinado).
    pathCurveRotated(curve, clip) {
        const { ctx, viewport } = this;
        if (curve.kind === 'segment') {
            const a = viewport.worldToScreen(curve.a);
            const b = viewport.worldToScreen(curve.b);
            if (clip) {
                pathDashedSegment(ctx, a.x, a.y, b.x, b.y, clip);
                return;
            }
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(b.x, b.y);
            return;
        }
        const c = viewport.worldToScreen(curve.center);
        const r = curve.radius * viewport.scale;
        if (curve.kind === 'circle') {
            if (clip) {
                pathDashedArc(ctx, c.x, c.y, r, 0, 1, Math.PI * 2, clip);
                return;
            }
            ctx.moveTo(c.x + r, c.y);
            ctx.arc(c.x, c.y, r, 0, Math.PI * 2);
            return;
        }
        const start = viewport.screenAngle(curve.start);
        if (clip) {
            pathDashedArc(ctx, c.x, c.y, r, start, -1, arcSweep(curve.start, curve.end), clip);
            return;
        }
        ctx.moveTo(c.x + Math.cos(start) * r, c.y + Math.sin(start) * r);
        ctx.arc(c.x, c.y, r, start, viewport.screenAngle(curve.end), true);
    }

    drawEllipse(entity, clip = null) {
        const { ctx, viewport } = this;
        const c = viewport.worldToScreen(entity.center);
        const majorLen = Math.hypot(entity.major.x, entity.major.y) * viewport.scale;
        const minorLen = majorLen * entity.ratio;
        const rotation = viewport.screenAngle(Math.atan2(entity.major.y, entity.major.x));
        if (clip) {
            const full = ellipseIsFull(entity);
            const start = entity.start ?? 0;
            const sweep = full ? Math.PI * 2 : arcSweep(start, entity.end ?? Math.PI * 2);
            strokeDashedEllipse(ctx, c.x, c.y, majorLen, minorLen, rotation, full ? 0 : -start, full ? 1 : -1, sweep, clip);
            return;
        }
        ctx.beginPath();
        if (ellipseIsFull(entity)) {
            ctx.ellipse(c.x, c.y, majorLen, minorLen, rotation, 0, Math.PI * 2);
        } else {
            // Canvas usa Y para baixo: parâmetros anti-horários viram horários.
            ctx.ellipse(c.x, c.y, majorLen, minorLen, rotation, -(entity.start ?? 0), -(entity.end ?? Math.PI * 2), true);
        }
        ctx.stroke();
    }

    drawSpline(entity, style, clip = null) {
        const { ctx, viewport } = this;
        if (!entity._sampledPts) {
            entity._sampledPts = sampleSpline(ensureSplineGeometry(entity), 16);
        }
        const pts = entity._sampledPts;
        if (!pts || pts.length < 2) return;
        if (viewport.rotation) return this.drawSplineRotated(entity, pts, style, clip);

        const scale = viewport.scale;
        const ox = viewport.originX;
        const oy = viewport.originY;

        // Decimação espacial adaptativa (LOD): ao afastar o zoom, ignora pontos consecutivos com distância em tela < 1px
        const minStepSq = 1.0;
        let lastSx = pts[0].x * scale + ox;
        let lastSy = -pts[0].y * scale + oy;
        const screenPts = [{ x: lastSx, y: lastSy }];

        const lastIdx = pts.length - 1;
        for (let i = 1; i <= lastIdx; i++) {
            const sx = pts[i].x * scale + ox;
            const sy = -pts[i].y * scale + oy;
            if (i === lastIdx) {
                screenPts.push({ x: sx, y: sy });
            } else {
                const dx = sx - lastSx;
                const dy = sy - lastSy;
                if (dx * dx + dy * dy >= minStepSq) {
                    screenPts.push({ x: sx, y: sy });
                    lastSx = sx;
                    lastSy = sy;
                }
            }
        }
        if (clip) {
            strokeDashedPolyline(ctx, screenPts, clip);
        } else {
            ctx.beginPath();
            screenPts.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
            ctx.stroke();
        }

        if (style.dashed && entity.fitPoints) {
            ctx.setLineDash([]);
            entity.fitPoints.forEach((p) => {
                const sx = p.x * scale + ox;
                const sy = -p.y * scale + oy;
                ctx.strokeRect(sx - 3, sy - 3, 6, 6);
            });
        }
    }

    drawSplineRotated(entity, pts, style, clip) {
        const { ctx, viewport } = this;
        const screenPts = pts.map((p) => viewport.worldToScreen(p));
        if (clip) {
            strokeDashedPolyline(ctx, screenPts, clip);
        } else {
            ctx.beginPath();
            screenPts.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
            ctx.stroke();
        }
        if (style.dashed && entity.fitPoints) {
            ctx.setLineDash([]);
            entity.fitPoints.forEach((p) => {
                const s = viewport.worldToScreen(p);
                ctx.strokeRect(s.x - 3, s.y - 3, 6, 6);
            });
        }
    }

    drawImage(entity, style) {
        const { ctx, viewport } = this;
        const img = loadImage(entity.src, () => { this.needsRedraw = true; this.onImageReady?.(); });
        const corners = imageCorners(entity);
        const p0 = viewport.worldToScreen(corners[3]); // canto superior esquerdo em tela
        const w = entity.width * viewport.scale;
        const h = entity.height * viewport.scale;
        ctx.save();
        ctx.translate(p0.x, p0.y);
        ctx.rotate(viewport.screenAngle(((entity.rotation ?? 0) * Math.PI) / 180));
        ctx.globalAlpha = (style.alpha ?? 1) * (entity.opacity ?? 1);
        if (img.complete && img.naturalWidth > 0) {
            if (entity.mirrored) {
                ctx.translate(w, 0);
                ctx.scale(-1, 1);
            }
            const c = entity.clip;
            if (c) {
                // Espelhada, a faixa visível [u0,u1] vem das colunas [1-u1, 1-u0] da imagem.
                const su = entity.mirrored ? 1 - c.u1 : c.u0;
                const nw = img.naturalWidth;
                const nh = img.naturalHeight;
                ctx.drawImage(img, su * nw, (1 - c.v1) * nh, (c.u1 - c.u0) * nw, (c.v1 - c.v0) * nh, su * w, (1 - c.v1) * h, (c.u1 - c.u0) * w, (c.v1 - c.v0) * h);
            } else {
                ctx.drawImage(img, 0, 0, w, h);
            }
        } else {
            ctx.strokeRect(0, 0, w, h);
        }
        ctx.restore();
        if (style.dashed) {
            const corners = imageVisibleCorners(entity).map((c) => viewport.worldToScreen(c));
            const clip = dashClipFor([6, 4], viewport, style.width ?? 1);
            ctx.beginPath();
            if (corners.every((c) => c.x >= 0 && c.x <= viewport.width && c.y >= 0 && c.y <= viewport.height)) {
                corners.forEach((c, i) => (i === 0 ? ctx.moveTo(c.x, c.y) : ctx.lineTo(c.x, c.y)));
                ctx.closePath();
            } else {
                corners.forEach((c, i) => {
                    const next = corners[(i + 1) % corners.length];
                    pathDashedSegment(ctx, c.x, c.y, next.x, next.y, clip);
                });
            }
            ctx.stroke();
        }
    }

    drawHatch(entity, style) {
        const { ctx, viewport } = this;
        const box = hatchBox(entity);
        const corners = [
            { x: box.minX, y: box.minY }, { x: box.maxX, y: box.maxY },
            { x: box.minX, y: box.maxY }, { x: box.maxX, y: box.minY },
        ].map((p) => viewport.worldToScreen(p));
        const xs = corners.map((p) => p.x), ys = corners.map((p) => p.y);
        const left = Math.max(0, Math.min(...xs));
        const right = Math.min(viewport.width, Math.max(...xs));
        const top = Math.max(0, Math.min(...ys));
        const bottom = Math.min(viewport.height, Math.max(...ys));
        if (right <= left || bottom <= top || (right - left < 1.5 && bottom - top < 1.5)) return;

        const path = new Path2D();
        hatchPath(entity, (p) => viewport.worldToScreen(p), path);
        const families = hatchFamilies(entity);
        ctx.save();
        const smudge = () => {
            // Padrão mais fino que a tela consegue mostrar: mancha translúcida em vez de milhares de traços.
            ctx.globalAlpha = (style.alpha ?? 1) * 0.25;
            ctx.fill(path, 'evenodd');
        };
        if (families.length === 0) {
            ctx.globalAlpha = (style.alpha ?? 1) * (entity.opacity ?? 0.35);
            ctx.fill(path, 'evenodd');
        } else if (!(Math.min(...families.map((f) => Math.abs(f.dy))) * viewport.scale >= 1.5)) {
            smudge();
        } else {
            ctx.clip(path, 'evenodd');
            const visible = viewport.visibleBox?.() ?? box;
            const area = { minX: Math.max(box.minX, visible.minX), minY: Math.max(box.minY, visible.minY), maxX: Math.min(box.maxX, visible.maxX), maxY: Math.min(box.maxY, visible.maxY) };
            const lines = new Path2D();
            const dots = new Path2D();
            const at = (p0, dir, t) => viewport.worldToScreen({ x: p0.x + dir.x * t, y: p0.y + dir.y * t });
            const complete = forEachPatternPiece(families, area, (kind, f, p0, dir, t0, t1) => {
                const a = at(p0, dir, t0);
                if (kind === 'dot') { dots.rect(a.x - 0.75, a.y - 0.75, 1.5, 1.5); return; }
                const b = at(p0, dir, t1);
                lines.moveTo(a.x, a.y);
                lines.lineTo(b.x, b.y);
            }, { maxPieces: 60000 });
            if (!complete) smudge();
            else {
                ctx.lineWidth = Math.max(0.8, (style.width ?? 1) * 0.7);
                ctx.setLineDash([]);
                ctx.stroke(lines);
                ctx.fillStyle = ctx.strokeStyle;
                ctx.fill(dots);
            }
        }
        ctx.restore();
        if (style.dashed) {
            const clip = dashClipFor([6, 4], viewport, style.width ?? 1);
            ctx.setLineDash([6, 4]);
            if (left === Math.min(a.x, b.x) && right === Math.max(a.x, b.x) && top === Math.min(a.y, b.y) && bottom === Math.max(a.y, b.y)) {
                ctx.stroke(path);
            } else {
                // Borda saindo da tela: recorta. Cada aresta recomeça o padrão, o que não se percebe com esse zoom.
                ctx.beginPath();
                entity.loops.forEach((loop) => polylineCurves(loop.vertices, true).forEach((curve) => this.pathCurve(curve, clip)));
                ctx.stroke();
            }
        }
    }

    drawDimension(entity, style, clip = null) {
        const { ctx, viewport } = this;
        const g = dimensionGeometry(entity, this.currentDimStyle);
        ctx.beginPath();
        g.segments.forEach((seg) => this.pathCurve({ kind: 'segment', a: seg.a, b: seg.b }, clip));
        if (g.arcs) {
            g.arcs.forEach((arc) => {
                this.pathCurve({ kind: 'arc', center: arc.center, radius: arc.radius, start: arc.startAngle, end: arc.endAngle }, clip);
            });
        }
        ctx.stroke();
        ctx.setLineDash([]);
        g.arrows.forEach((tri) => {
            ctx.beginPath();
            tri.forEach((p, i) => {
                const s = viewport.worldToScreen(p);
                if (i === 0) ctx.moveTo(s.x, s.y);
                else ctx.lineTo(s.x, s.y);
            });
            ctx.closePath();
            ctx.fill();
        });
        g.texts.forEach((t) => this.drawText(t, { ...style, dashed: false }));
    }

    drawText(entity, style) {
        const { ctx, viewport } = this;
        const px = (entity.height || 2.5) * viewport.scale;
        if (px < 0.75) return;
        const p = viewport.worldToScreen(entity.position);
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(viewport.screenAngle(((entity.rotation ?? 0) * Math.PI) / 180));
        if (entity.mirrored) ctx.scale(-1, 1);
        ctx.fillStyle = style.color;
        if (px < 3.5) {
            // Text Greeking (padrão CAD): abaixo de 3.5px os glifos são ilegíveis.
            // Barra por linha, sem o motor de fontes, no mesmo lugar e ângulo do texto.
            const greekLines = typeof entity.text === 'string' ? entity.text.split('\n') : ['    '];
            const anchorX = textAnchorX(entity, viewport.scale);
            const startY = textStartY(entity, px, greekLines.length);
            const boxWidthPx = entity.boxWidth > 0 ? entity.boxWidth * viewport.scale : Infinity;
            greekLines.forEach((line, index) => {
                const w = Math.min(Math.max(line.length * px * 0.6, 2), boxWidthPx);
                const halign = entity.halign ?? 'left';
                const x = halign === 'center' ? anchorX - w / 2 : halign === 'right' ? anchorX - w : anchorX;
                ctx.fillRect(x, startY + index * px * LINE_SPACING - px * 0.8, w, Math.max(px * 0.7, 0.8));
            });
            ctx.restore();
            return;
        }
        ctx.font = canvasFont(entity, fontEm(px));
        ctx.textBaseline = 'alphabetic';

        const rawLines = String(entity.text ?? '').split('\n');
        let lines = rawLines;
        if (entity.boxWidth && entity.boxWidth > 0) {
            const boxWidthPx = entity.boxWidth * viewport.scale;
            lines = [];
            for (const rawLine of rawLines) {
                const words = rawLine.split(' ');
                let currentLine = '';
                for (let i = 0; i < words.length; i++) {
                    const word = words[i];
                    if (!currentLine) {
                        currentLine = word;
                    } else {
                        const testLine = currentLine + ' ' + word;
                        const testW = ctx.measureText(testLine).width;
                        if (testW <= boxWidthPx) {
                            currentLine = testLine;
                        } else {
                            lines.push(currentLine);
                            currentLine = word;
                        }
                    }
                }
                if (currentLine || !rawLine.trim()) { // linha vazia do MTEXT mantém a altura
                    lines.push(currentLine);
                }
            }
        }

        const halign = entity.halign ?? 'left';
        const valign = entity.valign ?? (entity.attachmentPoint ? 'top' : 'baseline');
        const lineSpacing = px * LINE_SPACING;
        const totalHeight = px + (lines.length - 1) * lineSpacing;

        const startY = textStartY(entity, px, lines.length);

        const measuredWidths = lines.map((l) => ctx.measureText(l).width);
        const maxMeasuredWidth = Math.max(...measuredWidths, 1);

        const anchorX = textAnchorX(entity, viewport.scale);

        lines.forEach((line, index) => {
            const lineWidth = measuredWidths[index];
            let lineX = anchorX;
            if (halign === 'center') {
                lineX = anchorX - lineWidth / 2;
            } else if (halign === 'right') {
                lineX = anchorX - lineWidth;
            }
            const lineY = startY + index * lineSpacing;
            ctx.fillText(line, lineX, lineY);
        });

        if (style.dashed) {
            let boxX = anchorX;
            if (halign === 'center') boxX = anchorX - maxMeasuredWidth / 2;
            else if (halign === 'right') boxX = anchorX - maxMeasuredWidth;

            let boxY = 0;
            if (valign === 'top') boxY = 0;
            else if (valign === 'middle') boxY = -totalHeight / 2;
            else if (valign === 'bottom') boxY = -totalHeight;
            else boxY = -px;

            ctx.strokeRect(boxX, boxY, maxMeasuredWidth, totalHeight);
        }
        ctx.restore();
    }

    // Alça de concordância: círculo com um arco desenhado dentro, para diferenciar das alças quadradas.
    drawFilletGrips(grips, hoverGrip, activeGrip) {
        const { ctx, viewport } = this;
        ctx.save();
        ctx.setLineDash([]);
        grips.forEach((g) => {
            const s = viewport.worldToScreen(g.point);
            const isActive = Boolean(activeGrip && activeGrip.id === g.id);
            const isHover = !isActive && Boolean(hoverGrip && hoverGrip.id === g.id);
            const r = isActive || isHover ? 6 : 5;
            ctx.beginPath();
            ctx.arc(s.x, s.y, r, 0, Math.PI * 2);
            ctx.fillStyle = isActive ? '#ff3b30' : isHover ? '#ff9500' : this.theme.gripFill;
            ctx.strokeStyle = isActive || isHover ? '#ffffff' : this.theme.grip;
            ctx.lineWidth = 1;
            ctx.fill();
            ctx.stroke();
            // Pequeno arco voltado para o canto, como ícone de concordância.
            const toCorner = viewport.screenAngle(Math.atan2(g.corner.bisector.y, g.corner.bisector.x)) + Math.PI;
            ctx.beginPath();
            ctx.arc(s.x - Math.cos(toCorner) * 1.5, s.y - Math.sin(toCorner) * 1.5, r - 2.5, toCorner - Math.PI / 2.4, toCorner + Math.PI / 2.4);
            ctx.strokeStyle = isActive || isHover ? '#ffffff' : this.theme.grip;
            ctx.lineWidth = 1.2;
            ctx.stroke();
        });
        ctx.restore();
    }

    drawFilletLabel(label) {
        const { ctx, viewport } = this;
        const s = viewport.worldToScreen(label.point);
        ctx.save();
        ctx.font = '12px system-ui, sans-serif';
        const w = ctx.measureText(label.text).width + 10;
        const x = s.x + 14;
        const y = s.y + 14;
        ctx.fillStyle = 'rgba(0, 0, 0, 0.7)';
        ctx.fillRect(x, y, w, 18);
        ctx.fillStyle = '#ffffff';
        ctx.textBaseline = 'middle';
        ctx.fillText(label.text, x + 5, y + 9);
        ctx.restore();
    }

    drawGrips(entity, hoverGrip, activeGrip) {
        const { ctx, viewport } = this;
        const grips = getEntityGrips(entity, this.currentDimStyle);
        ctx.save();
        ctx.setLineDash([]);
        ctx.lineWidth = 1;
        const seen = new Set();
        grips.forEach((g) => {
            const s = viewport.worldToScreen(g.point);
            const key = `${Math.round(s.x)}:${Math.round(s.y)}`;
            if (seen.has(key)) return;
            seen.add(key);
            const isActive = Boolean(activeGrip && activeGrip.entityId === g.entityId && activeGrip.type === g.type && activeGrip.index === g.index);
            const isHover = !isActive && Boolean(hoverGrip && (hoverGrip.id === g.id || Math.hypot(g.point.x - hoverGrip.point.x, g.point.y - hoverGrip.point.y) < 1e-4));
            const size = isActive || isHover ? 8 : 6;
            if (isActive) {
                ctx.fillStyle = '#ff3b30';
                ctx.strokeStyle = '#ffffff';
            } else if (isHover) {
                ctx.fillStyle = '#ff9500';
                ctx.strokeStyle = '#ffffff';
            } else {
                ctx.fillStyle = this.theme.gripFill;
                ctx.strokeStyle = this.theme.grip;
            }
            ctx.fillRect(s.x - size / 2, s.y - size / 2, size, size);
            ctx.strokeRect(s.x - size / 2 + 0.5, s.y - size / 2 + 0.5, size - 1, size - 1);
        });
        ctx.restore();
    }

    drawTracking({ points, lines }) {
        const { ctx, viewport } = this;
        ctx.save();
        ctx.setLineDash([]);
        ctx.strokeStyle = this.theme.tracking;
        ctx.lineWidth = 1;
        (points ?? []).forEach((tp) => {
            const s = viewport.worldToScreen(tp.point);
            ctx.beginPath();
            ctx.moveTo(s.x - 5, s.y);
            ctx.lineTo(s.x + 5, s.y);
            ctx.moveTo(s.x, s.y - 5);
            ctx.lineTo(s.x, s.y + 5);
            ctx.stroke();
        });
        ctx.setLineDash([6, 4]);
        ctx.strokeStyle = this.theme.trackingLine;
        const reach = viewport.pixelsToWorld(viewport.width + viewport.height) * 2;
        (lines ?? []).forEach((line) => {
            ctx.beginPath();
            if (line.kind === 'circle') {
                this.pathCurve({ kind: 'circle', center: line.center, radius: line.radius }, dashClipFor([6, 4], viewport, 1));
            } else {
                const dir = { x: Math.cos(line.angle), y: Math.sin(line.angle) };
                const a = line.kind === 'ray' ? line.origin : { x: line.origin.x - dir.x * reach, y: line.origin.y - dir.y * reach };
                const b = { x: line.origin.x + dir.x * reach, y: line.origin.y + dir.y * reach };
                const sa = viewport.worldToScreen(a);
                const sb = viewport.worldToScreen(b);
                ctx.moveTo(sa.x, sa.y);
                ctx.lineTo(sb.x, sb.y);
            }
            ctx.stroke();
        });
        ctx.restore();
    }

    // Menor distância entre duas entidades selecionadas: direta, X (vermelho) e Y (verde).
    drawSelectionMeasure({ a, b, distance, dx, dy }) {
        const { ctx, viewport } = this;
        const origin = a.y <= b.y ? a : b;
        const other = origin === a ? b : a;
        const o = viewport.worldToScreen(origin);
        const t = viewport.worldToScreen(other);
        const xEnd = viewport.worldToScreen({ x: other.x, y: origin.y });
        const yEnd = viewport.worldToScreen({ x: origin.x, y: other.y });
        const fmt = (v) => String(Number(v.toFixed(2)));
        const leg = (from, to, color, value, labelBg, labelFg) => {
            ctx.strokeStyle = color;
            ctx.fillStyle = color;
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(from.x, from.y);
            ctx.lineTo(to.x, to.y);
            ctx.stroke();
            const ang = Math.atan2(to.y - from.y, to.x - from.x);
            ctx.beginPath();
            ctx.moveTo(to.x, to.y);
            ctx.lineTo(to.x - 9 * Math.cos(ang - 0.35), to.y - 9 * Math.sin(ang - 0.35));
            ctx.lineTo(to.x - 9 * Math.cos(ang + 0.35), to.y - 9 * Math.sin(ang + 0.35));
            ctx.closePath();
            ctx.fill();
            const text = fmt(value);
            const mx = (from.x + to.x) / 2;
            const my = (from.y + to.y) / 2;
            const w = ctx.measureText(text).width + 8;
            ctx.fillStyle = labelBg;
            ctx.fillRect(mx - w / 2, my - 9, w, 18);
            ctx.strokeStyle = '#ffffff';
            ctx.strokeRect(mx - w / 2, my - 9, w, 18);
            ctx.fillStyle = labelFg;
            ctx.fillText(text, mx, my + 1);
        };
        ctx.save();
        ctx.setLineDash([]);
        ctx.font = '12px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        if (dx > 1e-9) leg(o, xEnd, '#ff7b7b', dx, '#ff7b7b', '#111111');
        if (dy > 1e-9) leg(o, yEnd, '#1fc46b', dy, '#1fc46b', '#111111');
        if (dx > 1e-9 && dy > 1e-9) leg(o, t, '#2bb5e0', distance, '#ffffff', '#111111');
        ctx.restore();
    }

    drawRubber(from, to) {
        const { ctx, viewport } = this;
        const a = viewport.worldToScreen(from);
        const b = viewport.worldToScreen(to);
        ctx.save();
        ctx.strokeStyle = this.theme.rubber;
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        pathDashedSegment(ctx, a.x, a.y, b.x, b.y, dashClipFor([4, 4], viewport, 1));
        ctx.stroke();
        ctx.restore();
    }

    drawWindow({ a, b, crossing }) {
        const { ctx, viewport } = this;
        const p = viewport.worldToScreen(a);
        const q = viewport.worldToScreen(b);
        ctx.save();
        ctx.fillStyle = crossing ? this.theme.crossingFill : this.theme.windowFill;
        ctx.strokeStyle = crossing ? this.theme.crossingStroke : this.theme.windowStroke;
        ctx.lineWidth = 1;
        ctx.setLineDash(crossing ? [5, 3] : []);
        const x = Math.min(p.x, q.x);
        const y = Math.min(p.y, q.y);
        const w = Math.abs(q.x - p.x);
        const h = Math.abs(q.y - p.y);
        ctx.fillRect(x, y, w, h);
        ctx.strokeRect(x + 0.5, y + 0.5, w, h);
        ctx.restore();
    }

    // Centro revelado ao passar pela borda: marca discreta, sem roubar o ponto de construção.
    drawCenterHint(point) {
        const { ctx, viewport } = this;
        const s = viewport.worldToScreen(point);
        const r = 6;
        ctx.save();
        ctx.strokeStyle = this.theme.snap;
        ctx.globalAlpha = 0.75;
        ctx.lineWidth = 1.5;
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.moveTo(s.x - r, s.y);
        ctx.lineTo(s.x + r, s.y);
        ctx.moveTo(s.x, s.y - r);
        ctx.lineTo(s.x, s.y + r);
        ctx.stroke();
        ctx.restore();
    }

    drawSnap({ mode, point, entity }) {
        const { ctx, viewport } = this;
        const s = viewport.worldToScreen(point);
        const r = 7;
        ctx.save();
        // Snap em cota fica roxo para não ser confundido com snap na geometria.
        ctx.strokeStyle = entity?.type === 'dimension' ? (this.theme.snapDim ?? this.theme.snap) : this.theme.snap;
        ctx.lineWidth = 2;
        ctx.setLineDash([]);
        ctx.beginPath();
        switch (mode) {
            case 'end':
                ctx.rect(s.x - r, s.y - r, r * 2, r * 2);
                break;
            case 'mid':
                ctx.moveTo(s.x, s.y - r);
                ctx.lineTo(s.x + r, s.y + r);
                ctx.lineTo(s.x - r, s.y + r);
                ctx.closePath();
                break;
            case 'cen':
                ctx.arc(s.x, s.y, r, 0, Math.PI * 2);
                break;
            case 'gcen':
                // Centro geométrico: círculo com cruz, como o GCEN do BricsCAD.
                ctx.arc(s.x, s.y, r, 0, Math.PI * 2);
                ctx.moveTo(s.x, s.y - r * 0.6);
                ctx.lineTo(s.x, s.y + r * 0.6);
                ctx.moveTo(s.x - r * 0.6, s.y);
                ctx.lineTo(s.x + r * 0.6, s.y);
                break;
            case 'int':
                ctx.moveTo(s.x - r, s.y - r);
                ctx.lineTo(s.x + r, s.y + r);
                ctx.moveTo(s.x + r, s.y - r);
                ctx.lineTo(s.x - r, s.y + r);
                break;
            case 'per':
                ctx.moveTo(s.x - r, s.y - r);
                ctx.lineTo(s.x - r, s.y + r);
                ctx.lineTo(s.x + r, s.y + r);
                ctx.moveTo(s.x - r, s.y);
                ctx.lineTo(s.x, s.y);
                ctx.lineTo(s.x, s.y + r);
                break;
            case 'qua':
                ctx.moveTo(s.x, s.y - r);
                ctx.lineTo(s.x + r, s.y);
                ctx.lineTo(s.x, s.y + r);
                ctx.lineTo(s.x - r, s.y);
                ctx.closePath();
                break;
            case 'tan':
                ctx.arc(s.x, s.y, r, 0, Math.PI * 2);
                ctx.moveTo(s.x - r, s.y - r);
                ctx.lineTo(s.x + r, s.y - r);
                break;
            case 'nea':
                // Ampulheta (Nearest / Mais próximo no padrão AutoCAD/BricsCAD)
                ctx.moveTo(s.x - r, s.y - r);
                ctx.lineTo(s.x + r, s.y - r);
                ctx.lineTo(s.x - r, s.y + r);
                ctx.lineTo(s.x + r, s.y + r);
                ctx.closePath();
                break;
            case 'nod':
                // Nó / Terminal (Círculo com cruz interna)
                ctx.arc(s.x, s.y, r, 0, Math.PI * 2);
                ctx.moveTo(s.x - r * 0.7, s.y - r * 0.7);
                ctx.lineTo(s.x + r * 0.7, s.y + r * 0.7);
                ctx.moveTo(s.x + r * 0.7, s.y - r * 0.7);
                ctx.lineTo(s.x - r * 0.7, s.y + r * 0.7);
                break;
            case 'trk':
            case 'ext':
                ctx.strokeStyle = this.theme.tracking;
                ctx.moveTo(s.x - r, s.y - r);
                ctx.lineTo(s.x + r, s.y + r);
                ctx.moveTo(s.x + r, s.y - r);
                ctx.lineTo(s.x - r, s.y + r);
                break;
            case 'trkint':
                ctx.strokeStyle = this.theme.tracking;
                ctx.moveTo(s.x - r, s.y - r);
                ctx.lineTo(s.x + r, s.y + r);
                ctx.moveTo(s.x + r, s.y - r);
                ctx.lineTo(s.x - r, s.y + r);
                ctx.rect(s.x - r, s.y - r, r * 2, r * 2);
                break;
            default:
                ctx.moveTo(s.x - r, s.y - r);
                ctx.lineTo(s.x + r, s.y + r);
                ctx.moveTo(s.x + r, s.y - r);
                ctx.lineTo(s.x - r, s.y + r);
                ctx.rect(s.x - r, s.y - r, r * 2, r * 2);
        }
        ctx.stroke();
        ctx.restore();
    }

    // Mira no padrão do BricsCAD: eixos X vermelho e Y verde; mode 'select' (sem comando) = cruz + quadrado,
    // 'point' = só a cruz, 'pick' (pedindo objeto) = só o quadrado.
    // A cor segue o que está de fato sob o cursor (imagem raster, hachura), não só o tema:
    // fundo escuro usa as cores do tema escuro e fundo claro as do tema claro.
    drawCrosshair(cursor, snapped, mode = 'select') {
        const { ctx, viewport } = this;
        const s = viewport.worldToScreen(cursor);
        const dark = this.crosshairOnDark(s);
        const palette = dark === (this.theme.name === 'dark') ? this.theme : THEMES[dark ? 'dark' : 'light'];
        ctx.save();
        ctx.lineWidth = 1;
        ctx.setLineDash([]);
        if (mode === 'pick') {
            ctx.strokeStyle = palette.crosshair;
            ctx.strokeRect(s.x - 4.5, s.y - 4.5, 9, 9);
            ctx.restore();
            return;
        }
        const size = 32;
        ctx.strokeStyle = palette.crosshairX;
        ctx.beginPath();
        ctx.moveTo(s.x - size, s.y + 0.5);
        ctx.lineTo(s.x + size, s.y + 0.5);
        ctx.stroke();
        ctx.strokeStyle = palette.crosshairY;
        ctx.beginPath();
        ctx.moveTo(s.x + 0.5, s.y - size);
        ctx.lineTo(s.x + 0.5, s.y + size);
        ctx.stroke();
        if (!snapped && mode !== 'point') {
            ctx.strokeStyle = palette.crosshair;
            ctx.strokeRect(s.x - 4.5, s.y - 4.5, 9, 9);
        }
        ctx.restore();
    }

    // Luminância média do que já foi desenhado em volta do cursor, com histerese para não piscar
    // ao passar por textura. Sem leitura de pixels (canvas sem getImageData), vale o tema.
    crosshairOnDark(s) {
        const fallback = this.theme.name === 'dark';
        // getImageData obriga o navegador a rasterizar a cena pendente e ler da GPU. Com a cena
        // parada, a amostra só muda quando o cursor anda alguns pixels: reaproveita a última.
        const cellKey = `${this.sceneVersion ?? 0}|${this.theme.name}|${Math.round(s.x / CROSSHAIR_SAMPLE_CELL)}|${Math.round(s.y / CROSSHAIR_SAMPLE_CELL)}`;
        if (this.crosshairSampleKey === cellKey && this.lastCrosshairDark !== undefined) return this.lastCrosshairDark;
        this.crosshairSampleKey = cellKey;
        const ctx = this.sceneCtx ?? this.ctx;
        const dpr = this.dpr || 1;
        const half = 12;
        const x = Math.max(0, Math.round((s.x - half) * dpr));
        const y = Math.max(0, Math.round((s.y - half) * dpr));
        const w = Math.min(Math.round(half * 2 * dpr), (this.canvas?.width ?? 0) - x);
        const h = Math.min(Math.round(half * 2 * dpr), (this.canvas?.height ?? 0) - y);
        if (!(w > 0 && h > 0) || typeof ctx.getImageData !== 'function') return (this.lastCrosshairDark = fallback);
        let data;
        try {
            data = ctx.getImageData(x, y, w, h)?.data;
        } catch {
            data = null;
        }
        if (!data?.length) return (this.lastCrosshairDark = fallback);
        let sum = 0;
        let count = 0;
        for (let i = 0; i < data.length; i += 4) {
            const a = data[i + 3] / 255;
            const bg = fallback ? 0.11 : 0.98;
            const lum = (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) / 255;
            sum += lum * a + bg * (1 - a);
            count += 1;
        }
        const lum = sum / count;
        const previous = this.lastCrosshairDark ?? fallback;
        const dark = previous ? lum < 0.55 : lum < 0.4;
        this.lastCrosshairDark = dark;
        return dark;
    }

    drawLxdsBackgroundWatermark() {
        const { ctx, viewport } = this;
        ctx.save();
        ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

        ctx.save();
        ctx.rotate((-25 * Math.PI) / 180);
        ctx.font = '700 22px system-ui, -apple-system, sans-serif';
        ctx.fillStyle = this.theme.name === 'light' ? 'rgba(215, 120, 0, 0.08)' : 'rgba(255, 175, 20, 0.07)';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';

        const stepX = 460;
        const stepY = 160;
        const diag = Math.hypot(viewport.width, viewport.height) * 1.5;
        const text = tr('FORMATO .LXDS • VISUALIZAÇÃO EXPERIMENTAL');
        for (let y = -diag; y < diag; y += stepY) {
            for (let x = -diag; x < diag; x += stepX) {
                ctx.fillText(text, x, y);
            }
        }
        ctx.restore();
        ctx.restore();
    }

    drawLxdsHeaderBadge() {
        const { ctx, viewport } = this;
        ctx.save();
        ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

        const badgeText = tr('⚠️ ARQUIVO .LXDS — VISUALIZAÇÃO EXPERIMENTAL (ENG. REVERSA) • CONFIRA MEDIDAS ANTES DE CORTAR');
        ctx.font = '600 11px system-ui, -apple-system, sans-serif';
        const textWidth = ctx.measureText(badgeText).width;
        const badgeW = textWidth + 28;
        const badgeH = 26;
        const badgeX = (viewport.width - badgeW) / 2;
        const badgeY = 10;

        ctx.fillStyle = this.theme.name === 'light' ? 'rgba(255, 243, 205, 0.94)' : 'rgba(38, 25, 6, 0.88)';
        ctx.strokeStyle = this.theme.name === 'light' ? 'rgba(220, 130, 0, 0.65)' : 'rgba(255, 175, 20, 0.55)';
        ctx.lineWidth = 1;

        const r = 6;
        ctx.beginPath();
        ctx.moveTo(badgeX + r, badgeY);
        ctx.arcTo(badgeX + badgeW, badgeY, badgeX + badgeW, badgeY + badgeH, r);
        ctx.arcTo(badgeX + badgeW, badgeY + badgeH, badgeX, badgeY + badgeH, r);
        ctx.arcTo(badgeX, badgeY + badgeH, badgeX, badgeY, r);
        ctx.arcTo(badgeX, badgeY, badgeX + badgeW, badgeY, r);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = this.theme.name === 'light' ? '#9a5800' : '#f5a623';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(badgeText, viewport.width / 2, badgeY + badgeH / 2);
        ctx.restore();
    }

    drawCdrHeaderBadge() {
        const { ctx, viewport } = this;
        ctx.save();
        ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

        const badgeText = tr('🎨 ARQUIVO .CDR (COREL) — MODO VISUALIZAÇÃO E MEDIÇÃO • USE COTAS OU DESENHE VETORES');
        ctx.font = '600 11px system-ui, -apple-system, sans-serif';
        const textWidth = ctx.measureText(badgeText).width;
        const badgeW = textWidth + 28;
        const badgeH = 26;
        const badgeX = (viewport.width - badgeW) / 2;
        const badgeY = 10;

        ctx.fillStyle = this.theme.name === 'light' ? 'rgba(224, 242, 254, 0.94)' : 'rgba(8, 47, 73, 0.88)';
        ctx.strokeStyle = this.theme.name === 'light' ? 'rgba(14, 165, 233, 0.65)' : 'rgba(56, 189, 248, 0.55)';
        ctx.lineWidth = 1;

        const r = 6;
        ctx.beginPath();
        ctx.moveTo(badgeX + r, badgeY);
        ctx.arcTo(badgeX + badgeW, badgeY, badgeX + badgeW, badgeY + badgeH, r);
        ctx.arcTo(badgeX + badgeW, badgeY + badgeH, badgeX, badgeY + badgeH, r);
        ctx.arcTo(badgeX, badgeY + badgeH, badgeX, badgeY, r);
        ctx.arcTo(badgeX, badgeY, badgeX + badgeW, badgeY, r);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = this.theme.name === 'light' ? '#0369a1' : '#38bdf8';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(badgeText, viewport.width / 2, badgeY + badgeH / 2);
        ctx.restore();
    }

    drawTerminal(entity, style) {
        const { ctx, viewport } = this;
        const pt = viewport.worldToScreen(entity.position);
        const r = 4;

        ctx.save();
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2);
        ctx.fillStyle = style.selected ? '#38bdf8' : (entity.color || '#ef4444');
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.2;
        ctx.stroke();

        const dir = (entity.orientation || 'n').toLowerCase();
        let dx = 0, dy = 0;
        if (dir === 'n') dy = -1;
        else if (dir === 's') dy = 1;
        else if (dir === 'e') dx = 1;
        else if (dir === 'w') dx = -1;

        const tickLen = 8;
        ctx.beginPath();
        ctx.moveTo(pt.x + dx * r, pt.y + dy * r);
        ctx.lineTo(pt.x + dx * (r + tickLen), pt.y + dy * (r + tickLen));
        ctx.strokeStyle = style.selected ? '#38bdf8' : (entity.color || '#ef4444');
        ctx.lineWidth = 2;
        ctx.stroke();

        if (entity.name) {
            ctx.font = '600 10px monospace';
            ctx.fillStyle = this.theme.text || '#ffffff';
            ctx.textAlign = dx < 0 ? 'right' : (dx > 0 ? 'left' : 'center');
            ctx.textBaseline = dy < 0 ? 'bottom' : (dy > 0 ? 'top' : 'middle');
            const textOffsetX = dx === 0 ? 0 : dx * (r + tickLen + 4);
            const textOffsetY = dy === 0 ? 0 : dy * (r + tickLen + 4);
            ctx.fillText(String(entity.name), pt.x + textOffsetX, pt.y + textOffsetY);
        }
        ctx.restore();
    }

    drawElmtHeaderBadge() {
        const { ctx, viewport } = this;
        ctx.save();
        ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

        const badgeText = tr('⚡ SÍMBOLO ELÉTRICO .ELMT (QELECTROTECH) — MODO EDIÇÃO DE COMPONENTE E TERMINAIS');
        ctx.font = '600 11px system-ui, -apple-system, sans-serif';
        const textWidth = ctx.measureText(badgeText).width;
        const badgeW = textWidth + 28;
        const badgeH = 26;
        const badgeX = (viewport.width - badgeW) / 2;
        const badgeY = 10;

        ctx.fillStyle = this.theme.name === 'light' ? 'rgba(254, 243, 199, 0.94)' : 'rgba(69, 26, 3, 0.88)';
        ctx.strokeStyle = this.theme.name === 'light' ? 'rgba(245, 158, 11, 0.65)' : 'rgba(251, 191, 36, 0.55)';
        ctx.lineWidth = 1;

        const r = 6;
        ctx.beginPath();
        ctx.moveTo(badgeX + r, badgeY);
        ctx.arcTo(badgeX + badgeW, badgeY, badgeX + badgeW, badgeY + badgeH, r);
        ctx.arcTo(badgeX + badgeW, badgeY + badgeH, badgeX, badgeY + badgeH, r);
        ctx.arcTo(badgeX, badgeY + badgeH, badgeX, badgeY, r);
        ctx.arcTo(badgeX, badgeY, badgeX + badgeW, badgeY, r);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = this.theme.name === 'light' ? '#b45309' : '#fef08a';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(badgeText, viewport.width / 2, badgeY + badgeH / 2);
        ctx.restore();
    }

    drawQetHeaderBadge() {
        const { ctx, viewport } = this;
        ctx.save();
        ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

        const badgeText = tr('⚡ PROJETO ELÉTRICO .QET (QELECTROTECH) — ESQUEMA & CHICOTE INDUSTRIAL');
        ctx.font = '600 11px system-ui, -apple-system, sans-serif';
        const textWidth = ctx.measureText(badgeText).width;
        const badgeW = textWidth + 28;
        const badgeH = 26;
        const badgeX = (viewport.width - badgeW) / 2;
        const badgeY = 10;

        ctx.fillStyle = this.theme.name === 'light' ? 'rgba(224, 242, 254, 0.94)' : 'rgba(8, 47, 73, 0.88)';
        ctx.strokeStyle = this.theme.name === 'light' ? 'rgba(14, 165, 233, 0.65)' : 'rgba(56, 189, 248, 0.55)';
        ctx.lineWidth = 1;

        const r = 6;
        ctx.beginPath();
        ctx.moveTo(badgeX + r, badgeY);
        ctx.arcTo(badgeX + badgeW, badgeY, badgeX + badgeW, badgeY + badgeH, r);
        ctx.arcTo(badgeX + badgeW, badgeY + badgeH, badgeX, badgeY + badgeH, r);
        ctx.arcTo(badgeX, badgeY + badgeH, badgeX, badgeY, r);
        ctx.arcTo(badgeX, badgeY, badgeX + badgeW, badgeY, r);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = this.theme.name === 'light' ? '#0369a1' : '#bae6fd';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(badgeText, viewport.width / 2, badgeY + badgeH / 2);
        ctx.restore();
    }

    drawCollaborators(collaborators, doc) {
        if (!Array.isArray(collaborators) || collaborators.length === 0) return;
        const { ctx, viewport } = this;

        collaborators.forEach((collab) => {
            const user = collab.user || {};
            const color = user.color || '#38bdf8';

            // 1. Destaque de Seleção Remota (caixa delimitadora pontilhada na cor do operador)
            if (Array.isArray(collab.selection) && collab.selection.length > 0 && doc?.entities) {
                collab.selection.forEach((id) => {
                    const entity = doc.entities.find((e) => e.id === id);
                    if (entity) {
                        const box = entityBox(entity);
                        if (boxesIntersect(box, viewport.visibleBox())) {
                            const pMin = viewport.worldToScreen({ x: box.minX, y: box.maxY });
                            const pMax = viewport.worldToScreen({ x: box.maxX, y: box.minY });
                            const pad = 4;
                            const w = Math.max(1, pMax.x - pMin.x + pad * 2);
                            const h = Math.max(1, pMax.y - pMin.y + pad * 2);

                            ctx.save();
                            ctx.strokeStyle = color;
                            ctx.lineWidth = 1.4;
                            ctx.setLineDash([4, 3]);
                            ctx.strokeRect(pMin.x - pad, pMin.y - pad, w, h);
                            ctx.restore();
                        }
                    }
                });
            }

            // 2. Cursor Remoto Estilo Figma no Espaço de Tela
            if (collab.cursor && typeof collab.cursor.x === 'number' && typeof collab.cursor.y === 'number') {
                const pt = viewport.worldToScreen(collab.cursor);
                if (pt.x < -100 || pt.x > viewport.width + 100 || pt.y < -100 || pt.y > viewport.height + 100) {
                    return;
                }

                ctx.save();
                ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

                // Desenha a seta do cursor apontando para pt
                ctx.beginPath();
                ctx.moveTo(pt.x, pt.y);
                ctx.lineTo(pt.x, pt.y + 14);
                ctx.lineTo(pt.x + 3.5, pt.y + 11.5);
                ctx.lineTo(pt.x + 8.5, pt.y + 16.5);
                ctx.lineTo(pt.x + 10.5, pt.y + 14.5);
                ctx.lineTo(pt.x + 5.5, pt.y + 9.5);
                ctx.lineTo(pt.x + 10, pt.y + 9.5);
                ctx.closePath();

                ctx.fillStyle = color;
                ctx.fill();
                ctx.strokeStyle = '#ffffff';
                ctx.lineWidth = 1;
                ctx.stroke();

                // Pílula com o nome do operador e ferramenta ativa
                const name = user.name || 'Colega';
                const toolText = collab.activeTool ? ` • ${collab.activeTool}` : '';
                const tagText = `${name}${toolText}`;

                ctx.font = '600 10px system-ui, -apple-system, sans-serif';
                const metrics = ctx.measureText(tagText);
                const tagW = metrics.width + 12;
                const tagH = 18;
                const tagX = pt.x + 8;
                const tagY = pt.y + 16;
                const r = 4;

                ctx.beginPath();
                ctx.moveTo(tagX + r, tagY);
                ctx.arcTo(tagX + tagW, tagY, tagX + tagW, tagY + tagH, r);
                ctx.arcTo(tagX + tagW, tagY + tagH, tagX, tagY + tagH, r);
                ctx.arcTo(tagX, tagY + tagH, tagX, tagY, r);
                ctx.arcTo(tagX, tagY, tagX + tagW, tagY, r);
                ctx.closePath();

                ctx.fillStyle = color;
                ctx.fill();
                ctx.strokeStyle = '#ffffff';
                ctx.lineWidth = 0.8;
                ctx.stroke();

                ctx.fillStyle = '#ffffff';
                ctx.textAlign = 'left';
                ctx.textBaseline = 'middle';
                ctx.fillText(tagText, tagX + 6, tagY + tagH / 2);

                ctx.restore();
            }
        });
    }
}

