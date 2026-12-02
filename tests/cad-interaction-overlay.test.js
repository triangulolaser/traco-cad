import test from 'node:test';
import assert from 'node:assert/strict';
import {Renderer, supportsOverlayHover} from '../src/cad/renderer.js';
import {Editor} from '../src/cad/editor.js';
import {Viewport} from '../src/cad/viewport.js';
import {createDocument} from '../src/cad/document.js';

test('overlay não rebaixa uma invalidação completa pendente', () => {
    const editor = {dirty:false, sceneDirty:false};
    Editor.prototype.invalidate.call(editor);
    Editor.prototype.invalidate.call(editor, true);
    assert.equal(editor.sceneDirty, true);
    assert.equal(editor.dirty, true);
});
test('movimento ocioso pede apenas camada de interação', () => {
    const editor = {dirty:false, sceneDirty:false};
    Editor.prototype.invalidate.call(editor, true);
    assert.equal(editor.sceneDirty, false);
    assert.equal(editor.dirty, true);
});
test('hover preserva espessura geométrica e seleção na escala atual', () => {
    const viewport = new Viewport(800,500); viewport.scale=3;
    const renderer = new Renderer({getContext:()=>({})}, viewport);
    const entity={id:'wide',type:'polyline',layer:'0',constantWidth:2};
    const state={doc:createDocument()};
    assert.equal(renderer.entityStyle(entity,state,false,true).width,6.6);
    assert.equal(renderer.entityStyle(entity,state,true,true).width,6.8);
    assert.equal(renderer.entityStyle(entity,state,true,true).dashed,true);
});

test('hover de preenchimento/transparência permanece na cena, nunca sobreposto', () => {
    for (const type of ['image','hatch','text','insert','dimension']) assert.equal(supportsOverlayHover({type}),false);
    for (const type of ['line','polyline','circle','arc','ellipse','spline']) assert.equal(supportsOverlayHover({type}),true);
});
