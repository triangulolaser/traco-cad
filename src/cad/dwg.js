// Suporte nativo a DWG (leitura e gravação) em memória via @node-projects/acad-ts.
// Não requer binários externos (dwg2dxf), QCAD ou endpoints de servidor.

import { createDocument, addEntities } from './document.js';
import { parseDxf, writeDxf } from './dxf.js';
import { readAsmCircles, restoreDwgCircles } from './dwg-circles.js';

/**
 * Converte um buffer binário DWG em texto DXF ASCII diretamente em memória.
 *
 * @param {ArrayBuffer|Uint8Array} buffer
 * @returns {Promise<string>}
 */
/**
 * O DxfWriter do acad-ts 3.2 omite do MULTILEADER o texto (304), a escala (40) do CONTEXT_DATA e o
 * comprimento do dogleg (40 dentro de LEADER{}), embora o leitor de DWG os preencha. Sem eles a
 * chamada perde o texto e o trecho horizontal (DWG 2018 de cliente, 14/10). Completa o writer uma vez.
 */
function patchMultiLeaderWriter(acad) {
    const proto = acad.DxfSectionWriterBase?.prototype;
    if (!proto || proto.__tracoMultiLeader) return;
    const writeContext = proto._writeAnnotContext;
    const writeRoot = proto._writeLeaderRoot;
    if (typeof writeContext !== 'function' || typeof writeRoot !== 'function') return;
    proto._writeAnnotContext = function (context, map) {
        this._writer.write(40, context.scaleFactor || 1);
        if (context.hasTextContents && context.textLabel) this._writer.write(304, context.textLabel);
        return writeContext.call(this, context, map);
    };
    proto._writeLeaderRoot = function (root) {
        if (root.landingDistance > 0) this._writer.write(40, root.landingDistance);
        return writeRoot.call(this, root);
    };
    proto.__tracoMultiLeader = true;
}

/**
 * O writeEntity do acad-ts 3.2 não despacha DimensionArc: o ARC_DIMENSION sai sem bloco nem pontos e a
 * cota some na importação (DWG de cliente, 03/11). Grava os dados logo após os comuns, onde o despacho ocorreria.
 */
function patchArcDimensionWriter(acad) {
    const proto = acad.DxfSectionWriterBase?.prototype;
    if (!proto || proto.__tracoArcDimension) return;
    const writeCommon = proto.writeCommonEntityData;
    if (typeof writeCommon !== 'function' || typeof proto._writeDimension !== 'function' || !acad.DimensionArc || !acad.DxfMap) return;
    proto.writeCommonEntityData = function (entity) {
        writeCommon.call(this, entity);
        if (entity instanceof acad.DimensionArc) this._writeDimension(entity, acad.DxfMap.create(entity.constructor.name));
    };
    proto.__tracoArcDimension = true;
}

/**
 * O DwgReader do acad-ts 3.2 deixa backgroundColor nulo no MTEXT com máscara "usar cor de fundo do desenho"
 * (flag 2), mas o DxfWriter lê backgroundColor.index sempre que há flag: o DWG inteiro falhava ao abrir
 * (DWG 2018 de cliente, MTEXT dentro de bloco, 07/12). Com a flag 2 a cor gravada é ignorada pelo leitor.
 */
export function patchMTextBackgroundWriter(acad) {
    const proto = acad.DxfSectionWriterBase?.prototype;
    if (!proto || proto.__tracoMTextBackground) return;
    const writeMText = proto._writeMText;
    if (typeof writeMText !== 'function' || !acad.Color) return;
    proto._writeMText = function (mtext, map) {
        if (!(mtext?.backgroundFillFlags > 0) || mtext.backgroundColor) return writeMText.call(this, mtext, map);
        mtext.backgroundColor = new acad.Color(7);
        try {
            return writeMText.call(this, mtext, map);
        } finally {
            mtext.backgroundColor = null;
        }
    };
    proto.__tracoMTextBackground = true;
}

/** Versão gravada nos 6 primeiros bytes do DWG (AC1009 = R12, AC1032 = 2018...). */
export function dwgVersion(u8) {
    return String.fromCharCode(...u8.subarray(0, 6));
}

async function readDwg(buffer, includeLayouts = false, recoverCurves = false, recoverOffline = false) {
    const u8 = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    if (dwgVersion(u8) === 'AC1009') {
        const { r12DwgToDxfText } = await import('./dwgR12.js');
        return { text: r12DwgToDxfText(u8) };
    }
    const acad = await import('@node-projects/acad-ts');
    patchMultiLeaderWriter(acad);
    patchArcDimensionWriter(acad);
    patchMTextBackgroundWriter(acad);
    let modelerGeometry = false;
    const failedModelers = [];
    const modelerTypes = new Set([acad.ObjectType.REGION, acad.ObjectType.SOLID3D, acad.ObjectType.BODY]);
    const reader = new acad.DwgReader(u8, includeLayouts ? (_sender, event) => {
        // Entidades cujo payload não foi lido nem chegam à lista do Modelo.
        const match = /^Could not read (\d+) with handle:/.exec(event.message);
        if (match && modelerTypes.has(Number(match[1]))) {
            modelerGeometry = true;
            failedModelers.push(Number(match[1]));
        }
    } : null);
    const cadDoc = reader.read();

    const chunks = [];
    const stream = {
        write(text) { chunks.push(text); },
        flush() {},
        close() {},
        dispose() {},
    };
    const writer = new acad.DxfWriter(stream, cadDoc);
    writer.write();
    const layouts = includeLayouts ? Array.from(cadDoc.layouts).filter(l => l.isPaperSpace).map(l => ({
        name: l.name, order: l.tabOrder,
        viewports: Array.from(l.associatedBlock?.entities ?? []).filter(e => e instanceof acad.Viewport
            && e.id > 1 && e.activeStatus > 0 && e.width > 0 && e.height > 0 && e.viewHeight > 0)
            .map(e => ({
                id: e.id, center: { ...e.center }, viewCenter: { ...e.viewCenter },
                target: { ...e.viewTarget }, direction: { ...e.viewDirection },
                width: e.width, height: e.height, viewHeight: e.viewHeight,
                twist: e.twistAngle, flags: e.status, frozenLayers: e.frozenLayers.map(l => l.name),
            })),
    })).sort((a, b) => a.order - b.order) : [];
    if (includeLayouts && Array.from(cadDoc.entities).some(e => modelerTypes.has(e.objectType))) modelerGeometry = true;
    let circles = [], profile = [];
    if ((recoverCurves || recoverOffline) && failedModelers.length === 1 && failedModelers[0] === acad.ObjectType.SOLID3D &&
        !Array.from(cadDoc.entities).some(e => modelerTypes.has(e.objectType))) {
        try {
            const name = 'AcDb:AcDsPrototype_1b';
            const header = reader._fileHeader;
            const descriptor = header?.descriptors?.get(name);
            const size = descriptor?.decompressedSize * descriptor?.localSections?.length;
            if (size > 0 && size <= 8 * 1024 * 1024 && header.acadVersion === acad.ACadVersion.AC1032) {
                const section = reader._getSectionBuffer18(header, name);
                const signature = new TextEncoder().encode('ASM BinaryFile4');
                const start = section?.findIndex((b, i) => b === signature[0] &&
                    signature.every((v, j) => section[i + j] === v));
                if (start >= 4 && !section.subarray(start + signature.length).some((b, i, tail) =>
                    b === signature[0] && signature.every((v, j) => tail[i + j] === v))) {
                    const length = new DataView(section.buffer, section.byteOffset, section.byteLength).getUint32(start - 4, true);
                    if (length >= signature.length && length <= section.length - start) circles = readAsmCircles(section.subarray(start, start + length),
                        recoverOffline ? value => { profile = value; } : null);
                }
            }
        } catch {
            // Internal reader API is optional; preserve the existing recovery path.
        }
    }
    return { text: chunks.join(''), layouts, modelerGeometry, circles, profile };
}

export async function dwgToDxfText(buffer) {
    return (await readDwg(buffer)).text;
}

/**
 * Folhas do DWG com as entidades do espaço do papel lidas no DXF convertido.
 * Descarta folha sem janela e sem entidade, como readDxfLayouts faz no DXF: o
 * "Layout2" vazio de acadiso.dwt não pode virar aba nem impedir a recuperação
 * 2D, cujo candidato já vem sem essa folha.
 */
export function dwgSheets(layouts, parsed) {
    const sheets = layouts?.length ? layouts.map(layout => ({
        ...layout, entities: parsed.layouts?.find(l => l.name === layout.name)?.entities ?? [],
    })) : parsed.layouts;
    return sheets?.filter(sheet => sheet.entities.length || sheet.viewports.length);
}

export function acceptDwgProjection(native, sheets, candidate) {
    const curves = new Set(['line', 'arc', 'circle', 'polyline', 'spline', 'ellipse']);
    const count = (entities, filter) => entities.filter(filter).length;
    if (candidate.units !== native.units || !sheets.every(sheet =>
        candidate.layouts?.some(l => l.name === sheet.name &&
            l.entities.length >= sheet.entities.length &&
            sheet.viewports.every(v => l.viewports.some(w => w.id === v.id))))) return false;
    const types = new Set(native.entities.map(e => e.type));
    return count(candidate.entities, e => curves.has(e.type)) > count(native.entities, e => curves.has(e.type))
        && [...types].every(type => count(candidate.entities, e => e.type === type) >= count(native.entities, e => e.type === type));
}

/**
 * Lê um buffer binário de arquivo DWG (.dwg) e retorna um documento nativo do Traço CAD.
 *
 * @param {ArrayBuffer|Uint8Array} buffer
 * @param {Object} [options]
 * @param {string} [options.name]
 * @param {string|null} [options.filePath]
 * @returns {Promise<Object>} Traço CAD Document
 */
export async function dwgToDocument(buffer, { name = 'desenho.dwg', filePath = null, recoverProjection = null, recoverOffline = false, onProjection = () => {} } = {}) {
    const { text, layouts, modelerGeometry, circles, profile } = await readDwg(buffer, true, !!recoverProjection, recoverOffline);
    const parse = value => parseDxf(value, { preserveBlocks: true, preserveDimensions: true, dimensionColor: 1, includeLayouts: true });
    let parsed = parse(text);
    let sheets = dwgSheets(layouts, parsed);
    if (modelerGeometry && sheets?.some(l => l.viewports.length)) {
        let recovered = false;
        if (recoverProjection) {
            try {
                const candidate = parse(await recoverProjection());
                if (acceptDwgProjection(parsed, sheets, candidate)) {
                    // Mantenha as câmeras DWG (inclusive camadas congeladas); a conversão entrega o Modelo 2D.
                    sheets = sheets.map(sheet => ({
                        ...sheet, entities: candidate.layouts.find(l => l.name === sheet.name).entities,
                    }));
                    parsed = { ...candidate, entities: restoreDwgCircles(parsed.entities, candidate.entities, circles) };
                    recovered = true;
                }
            } catch {
                // A leitura parcial continua disponível com aviso, sem perder o Modelo.
            }
        }
        if (!recovered && recoverOffline && profile?.length &&
            parsed.layers.every(l => l.name === '0' || l.name.toLowerCase() === 'defpoints')) {
            parsed = { ...parsed, entities: [...parsed.entities, ...profile] };
            recovered = true;
        }
        onProjection(recovered);
    }

    // addEntities normaliza e dá id a cada entidade, como na abertura de DXF.
    return addEntities({
        ...createDocument(),
        layers: parsed.layers,
        blocks: parsed.blocks ?? {},
        entities: [],
        units: parsed.units,
        name,
        filePath: filePath || null,
        sourceFormat: 'dwg',
        ...(sheets?.some(l => l.entities.length || l.viewports.length) ? { layouts: sheets } : {}),
        ...(parsed.view ? { view: parsed.view } : {}),
    }, parsed.entities);
}

/**
 * Converte um documento do Traço CAD para binário AutoCAD DWG (.dwg).
 *
 * Passa pelo DXF completo do Traço (cotas, hachuras, splines, elipses, blocos,
 * textos e estilos) e deixa o acad-ts gravar o DWG, em vez de reescrever
 * entidade a entidade: assim o DWG nunca fica atrás do DXF.
 *
 * @param {Object} doc
 * @param {Object} [options]
 * @param {Object} [options.view]
 * @returns {Promise<Uint8Array>}
 */
export async function documentToDwg(doc, { view = doc.view } = {}) {
    const acad = await import('@node-projects/acad-ts');
    if (doc.layouts?.length) throw new Error('Desenhos com layouts devem ser salvos em .traco.');
    const dxfText = writeDxf(doc, { view });
    const cadDoc = new acad.DxfReader(new TextEncoder().encode(dxfText)).read();
    ensureDwgDefaults(acad, cadDoc);
    applyActiveView(acad, cadDoc, view);
    return acad.DwgWriter.writeToBuffer(cadDoc);
}

// O DxfReader do acad-ts não traz a altura do VPORT *Active; reaplica a vista.
function applyActiveView(acad, cadDoc, view) {
    if (!view?.center || !Number.isFinite(view.center.x) || !Number.isFinite(view.center.y) || !(view.height > 0)) return;
    const vp = Array.from(cadDoc.vPorts).find((v) => v.name.toLowerCase() === '*active');
    if (!vp) return;
    vp.center = new acad.XY(view.center.x, view.center.y);
    vp.viewHeight = view.height;
    if (view.aspectRatio > 0) vp.aspectRatio = view.aspectRatio;
}

// O cabeçalho DWG referencia ByLayer/ByBlock/Continuous e o layer 0; o DXF do
// Traço só declara os tipos de linha que usa.
function ensureDwgDefaults(acad, cadDoc) {
    const { LineType } = acad;
    for (const [name, make] of [
        [LineType.byLayerName, () => LineType.byLayer],
        [LineType.byBlockName, () => LineType.byBlock],
        [LineType.continuousName, () => LineType.continuous],
    ]) {
        if (!cadDoc.lineTypes.contains(name)) cadDoc.lineTypes.add(make());
    }
    // O acad-ts grava ACAD_FIELDLIST como dicionário comum e o motor ODA
    // (BricsCAD, QCAD) recusa o arquivo inteiro: "AcDbDictionary can't be cast
    // to AcDbFieldList". A lista é opcional e o Traço não usa campos.
    const root = cadDoc.rootDictionary;
    const fieldList = Array.from(root.entryNames).find((key) => key.toLowerCase() === 'acad_fieldlist');
    if (fieldList) root.remove(fieldList);
}

// Conversão legada no servidor para compatibilidade retroativa
export async function convertDwg(file, url, fetcher = globalThis.fetch) {
    if (file.size > 20 * 1024 * 1024) throw new Error('O limite para DWG é 20 MB.');
    if (!url) throw new Error('Conversão DWG não configurada.');
    const body = new FormData();
    body.append('file', file, file.name);
    const response = await fetcher(url, {
        method: 'POST', credentials: 'same-origin', body,
        headers: { Accept: 'application/json', 'X-CSRF-TOKEN': document.querySelector('meta[name="csrf-token"]')?.content || '' },
        signal: AbortSignal.timeout(75000),
    });
    if (!response.ok) {
        const error = await response.json().catch(() => null);
        throw new Error(error?.message || `Falha na conversão DWG (HTTP ${response.status}).`);
    }
    const text = await response.text();
    if (!/\bSECTION\b/.test(text) || !/\bEOF\b/.test(text)) throw new Error('O conversor não retornou um DXF válido.');
    return text;
}
