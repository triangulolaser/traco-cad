import { Viewport } from './viewport.js';

export function layoutOf(doc, name) {
    return doc?.layouts?.find(sheet => sheet.name === name) ?? null;
}

export function documentForLayout(doc, name) {
    const sheet = layoutOf(doc, name);
    return sheet ? { ...doc, entities: sheet.entities } : doc;
}

export function updateLayoutDocument(doc, name, edited) {
    if (!layoutOf(doc, name)) return edited;
    return { ...edited, entities: doc.entities, layouts: doc.layouts.map(sheet =>
        sheet.name === name ? { ...sheet, entities: edited.entities } : sheet) };
}

// Rendering only: the reference never enters the paper-space entity list or hit testing.
export function paperProjection(sheetView, view) {
    const { direction, target } = view;
    if (!direction || direction.z <= 0 || Math.hypot(direction.x, direction.y) > direction.z * 1e-8
        || (view.flags & (1 | 2 | 4 | 65536 | 131072))) return null;
    const projection = new Viewport(sheetView.width, sheetView.height);
    const center = sheetView.worldToScreen(view.center);
    projection.scale = sheetView.scale * view.height / view.viewHeight;
    projection.rotation = sheetView.rotation - view.twist;
    if (!Number.isFinite(projection.scale) || projection.scale <= 0) return null;
    projection.originX = 0;
    projection.originY = 0;
    const projectedTarget = projection.worldToScreen(target);
    const paperOffset = sheetView.worldToScreen({
        x: view.center.x - view.viewCenter.x * view.height / view.viewHeight,
        y: view.center.y - view.viewCenter.y * view.height / view.viewHeight,
    });
    projection.originX = paperOffset.x - projectedTarget.x;
    projection.originY = paperOffset.y - projectedTarget.y;
    return { projection, center };
}
