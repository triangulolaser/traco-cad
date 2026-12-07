import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { History, createDocument, addEntities } from '../src/cad/document.js';
import { TabManager } from '../src/cad.js';
import { COMMANDS } from '../src/cad/commands.js';
import { serializeDocument } from '../src/cad/storage.js';

test('History: rastreia dirty/clean com precisão através de commits, markClean e undo/redo', () => {
    const doc0 = createDocument();
    const history = new History(doc0);

    assert.equal(history.isDirty(), false, 'Histórico novo deve começar limpo');

    const doc1 = addEntities(doc0, [{ type: 'line', start: { x: 0, y: 0 }, end: { x: 10, y: 10 } }]);
    history.commit('Linha 1', doc1);
    assert.equal(history.isDirty(), true, 'Após commit deve estar sujo');

    history.markClean();
    assert.equal(history.isDirty(), false, 'Após markClean deve estar limpo');

    const doc2 = addEntities(doc1, [{ type: 'circle', center: { x: 20, y: 20 }, radius: 5 }]);
    history.commit('Círculo 1', doc2);
    assert.equal(history.isDirty(), true, 'Novo commit após salvar deve voltar a ficar sujo');

    // Desfaz o círculo -> volta ao ponto de salvamento!
    history.undo();
    assert.equal(history.isDirty(), false, 'Desfazer até o ponto de salvamento deve restaurar estado limpo');

    // Desfaz a linha -> antes do ponto de salvamento!
    history.undo();
    assert.equal(history.isDirty(), true, 'Desfazer para antes do ponto de salvamento deve considerar sujo');

    // Refaz até o ponto de salvamento
    history.redo();
    assert.equal(history.isDirty(), false, 'Refazer até o ponto de salvamento volta a ficar limpo');
});

test('serializeDocument preserva filePath', () => {
    const doc = { ...createDocument(), name: 'teste.dxf', filePath: '/Users/usuario/Downloads/teste.dxf' };
    const serialized = serializeDocument(doc);
    assert.equal(serialized.filePath, '/Users/usuario/Downloads/teste.dxf');
});

test('TabManager.isTabDirty: respeita documento salvo e limpo', () => {
    const editorMock = {
        doc: createDocument(),
        history: new History(createDocument()),
        onChange: () => {},
        selection: new Set(),
        invalidate: () => {},
        getSession: () => ({ history: new History(createDocument()), viewport: null, memory: {} }),
        setSession: () => {},
        zoomExtents: () => {},
        log: () => {},
    };

    const rootMock = {
        dataset: { storageScope: 'test' },
        querySelectorAll: () => [],
        querySelector: () => null,
        appendChild: () => {},
    };

    const tabManager = new TabManager(editorMock, rootMock);
    const doc = {
        ...createDocument(),
        name: 'peca.dxf',
        filePath: '/Users/usuario/Downloads/peca.dxf',
        entities: [{ type: 'line', start: { x: 0, y: 0 }, end: { x: 10, y: 0 } }],
    };
    const tab = tabManager.add(doc);
    assert.equal(tabManager.isTabDirty(tab), false, 'Aba recém aberta com arquivo deve estar limpa');

    // Adiciona entidade e faz commit
    const docEdited = addEntities(doc, [{ type: 'circle', center: { x: 5, y: 5 }, radius: 2 }]);
    tab.session.history.commit('Círculo', docEdited);
    assert.equal(tabManager.isTabDirty(tab), true, 'Aba com modificações não salvas deve estar suja');

    // Simula salvamento
    tab.session.history.markClean();
    assert.equal(tabManager.isTabDirty(tab), false, 'Após salvar e markClean, aba deve estar limpa');
});

test('SAVE em DXF no Desktop: sempre força showSaveDialog (Salvar Como) mesmo com filePath existente (estilo AutoCAD/BricsCAD)', async () => {
    let savedPath = null;
    let savedContent = null;
    let dialogOpened = false;
    let dialogOptions = null;

    globalThis.window = {
        desktopBridge: {
            isDesktop: true,
            saveFile: async (path, content) => {
                savedPath = path;
                savedContent = content;
                return true;
            },
            showSaveDialog: async (options) => {
                dialogOpened = true;
                dialogOptions = options;
                return '/Users/usuario/Documents/outro.dxf';
            },
        },
    };

    let doc = {
        ...createDocument(),
        name: 'new block (1).dxf',
        filePath: '/Users/usuario/Downloads/new block (1).dxf',
        entities: [{ type: 'line', start: { x: 0, y: 0 }, end: { x: 50, y: 50 } }],
    };
    const history = new History(doc);
    const docEdited = addEntities(doc, [{ type: 'circle', center: { x: 10, y: 10 }, radius: 5 }]);
    history.commit('Círculo', docEdited);

    assert.equal(history.isDirty(), true);

    const logs = [];
    const editor = {
        get doc() { return doc; },
        set doc(val) { doc = val; },
        history,
        tabs: { render: () => {}, save: () => {} },
        setDocumentName: (name, filePath) => {
            doc = { ...doc, name, filePath };
        },
        log: (msg) => logs.push(msg),
    };

    await COMMANDS.SAVE.run(editor);

    assert.equal(dialogOpened, true, 'Deve sempre abrir o diálogo de Salvar Como para DXF, protegendo o original');
    assert.equal(dialogOptions.defaultPath, '/Users/usuario/Downloads/new block (1).dxf', 'Deve sugerir o caminho atual como padrão');
    assert.equal(savedPath, '/Users/usuario/Documents/outro.dxf', 'Deve salvar no caminho confirmado no diálogo');
    assert.ok(savedContent.includes('SECTION'), 'Deve conter estrutura DXF válida');
    assert.equal(doc.filePath, '/Users/usuario/Documents/outro.dxf', 'Deve atualizar o filePath do documento');
    assert.equal(doc.name, 'outro.dxf', 'Deve atualizar o nome do documento');
    assert.equal(history.isDirty(), false, 'Histórico deve ficar limpo após salvar com sucesso');
    assert.ok(logs.some((l) => l.includes('Salvo em /Users/usuario/Documents/outro.dxf')));

    delete globalThis.window;
});

test('SAVE em DXF no Desktop: cancelamento do diálogo não altera o documento nem o estado dirty', async () => {
    let savedPath = null;
    let dialogOpened = false;

    globalThis.window = {
        desktopBridge: {
            isDesktop: true,
            saveFile: async (path) => {
                savedPath = path;
                return true;
            },
            showSaveDialog: async () => {
                dialogOpened = true;
                return null; // Usuário cancelou
            },
        },
    };

    const doc = {
        ...createDocument(),
        name: 'peca.dxf',
        filePath: '/Users/usuario/Downloads/peca.dxf',
        entities: [{ type: 'line', start: { x: 0, y: 0 }, end: { x: 10, y: 10 } }],
    };
    const history = new History(doc);
    const docEdited = addEntities(doc, [{ type: 'circle', center: { x: 5, y: 5 }, radius: 2 }]);
    history.commit('Círculo', docEdited);

    assert.equal(history.isDirty(), true);

    const logs = [];
    const editor = {
        get doc() { return history.present; },
        history,
        tabs: { render: () => {}, save: () => {} },
        log: (msg) => logs.push(msg),
    };

    await COMMANDS.SAVE.run(editor);

    assert.equal(dialogOpened, true);
    assert.equal(savedPath, null, 'Não deve gravar nenhum arquivo no disco quando cancelado');
    assert.equal(history.isDirty(), true, 'Documento deve permanecer sujo (dirty)');
    assert.ok(logs.some((l) => l.includes('Salvamento cancelado.')));

    delete globalThis.window;
});

test('SAVE no Desktop: abre showSaveDialog se filePath não existir (novo desenho)', async () => {
    let savedPath = null;
    let savedContent = null;
    let dialogOpened = false;

    globalThis.window = {
        desktopBridge: {
            isDesktop: true,
            saveFile: async (path, content) => {
                savedPath = path;
                savedContent = content;
                return true;
            },
            showSaveDialog: async (options) => {
                dialogOpened = true;
                assert.ok(options.filters.some((f) => f.extensions.includes('dxf')));
                return '/Users/usuario/Desktop/meu_projeto.dxf';
            },
        },
    };

    let doc = {
        ...createDocument(),
        name: 'Sem título.dxf',
        filePath: null,
        entities: [{ type: 'line', start: { x: 0, y: 0 }, end: { x: 10, y: 10 } }],
    };
    const history = new History(doc);

    const editor = {
        get doc() { return doc; },
        set doc(val) { doc = val; },
        history,
        tabs: { render: () => {}, save: () => {} },
        setDocumentName: (name, filePath) => {
            doc = { ...doc, name, filePath };
        },
        log: () => {},
    };

    await COMMANDS.SAVE.run(editor);

    assert.equal(dialogOpened, true, 'Deve abrir showSaveDialog para arquivo novo');
    assert.equal(savedPath, '/Users/usuario/Desktop/meu_projeto.dxf');
    assert.equal(doc.filePath, '/Users/usuario/Desktop/meu_projeto.dxf');
    assert.equal(doc.name, 'meu_projeto.dxf');
    assert.equal(history.isDirty(), false);

    delete globalThis.window;
});

test('SAVE em DXF na Web: sempre solicita nome antes de baixar e não entra em loop', async () => {
    let downloadedName = null;
    let downloadedContent = null;

    let doc = {
        ...createDocument(),
        name: 'original.dxf',
        filePath: null,
        entities: [{ type: 'line', start: { x: 0, y: 0 }, end: { x: 20, y: 20 } }],
    };
    const history = new History(doc);
    const docEdited = addEntities(doc, [{ type: 'circle', center: { x: 5, y: 5 }, radius: 2 }]);
    history.commit('Círculo', docEdited);

    const logs = [];
    const editor = {
        get doc() { return doc; },
        set doc(val) { doc = val; },
        history,
        tabs: { render: () => {}, save: () => {} },
        getString: async (prompt, { defaultValue }) => {
            assert.equal(defaultValue, 'original.dxf');
            return 'copia_revisada';
        },
        setDocumentName: (name, filePath) => {
            doc = { ...doc, name, filePath };
        },
        downloadText: (content, name) => {
            downloadedContent = content;
            downloadedName = name;
        },
        log: (msg) => logs.push(msg),
    };

    await COMMANDS.SAVE.run(editor);

    assert.equal(downloadedName, 'copia_revisada.dxf', 'Deve anexar .dxf e baixar com novo nome');
    assert.ok(downloadedContent.includes('SECTION'), 'Deve conter conteúdo DXF');
    assert.equal(doc.name, 'copia_revisada.dxf');
    assert.equal(history.isDirty(), false, 'Histórico deve ficar limpo após exportação');
    assert.ok(logs.some((l) => l.includes('Exportado copia_revisada.dxf')));
});

test('SAVE em arquivo não-DXF (ex: elmt) com filePath no Desktop: salva diretamente sem diálogo', async () => {
    let savedPath = null;
    let dialogOpened = false;

    globalThis.window = {
        desktopBridge: {
            isDesktop: true,
            saveFile: async (path) => {
                savedPath = path;
                return true;
            },
            showSaveDialog: async () => {
                dialogOpened = true;
                return '/Users/usuario/outro.elmt';
            },
        },
    };

    const doc = {
        ...createDocument(),
        sourceFormat: 'elmt',
        name: 'rele.elmt',
        filePath: '/Users/usuario/Projetos/rele.elmt',
        entities: [{ type: 'line', start: { x: 0, y: 0 }, end: { x: 10, y: 10 } }],
    };
    const history = new History(doc);

    const editor = {
        get doc() { return history.present; },
        history,
        tabs: { render: () => {}, save: () => {} },
        log: () => {},
    };

    await COMMANDS.SAVE.run(editor);

    assert.equal(dialogOpened, false, 'Não-DXF com filePath deve poder salvar diretamente');
    assert.equal(savedPath, '/Users/usuario/Projetos/rele.elmt');
    assert.equal(history.isDirty(), false);

    delete globalThis.window;
});

test('cad.css: define regras de alto contraste para modais em tema claro', () => {
    const css = readFileSync(new URL('../src/styles/cad.css', import.meta.url), 'utf-8');

    assert.ok(css.includes('.cad-app[data-cad-theme="light"] .cad-error-modal'));
    assert.ok(css.includes('.cad-app[data-cad-theme="light"] .cad-error-title'));
    assert.ok(css.includes('.cad-app[data-cad-theme="light"] .cad-error-badge-warning'));
    assert.ok(css.includes('.cad-app[data-cad-theme="light"] .cad-license-modal'));
    assert.ok(css.includes('.cad-app[data-cad-theme="light"] .cad-license-title'));
    assert.ok(css.includes('.cad-app[data-cad-theme="light"] .cad-license-card.is-highlight'));
    assert.ok(css.includes('.cad-confirm-modal'));
});

test('TabManager.render: aba com alterações não salvas recebe is-dirty e some ao salvar', () => {
    const fakeEl = () => {
        const el = { children: [], attrs: {}, className: '', textContent: '', title: '' };
        el.setAttribute = (k, v) => { el.attrs[k] = v; };
        el.appendChild = (c) => { el.children.push(c); };
        el.addEventListener = () => {};
        return el;
    };
    const prevDocument = globalThis.document;
    globalThis.document = { createElement: fakeEl };
    try {
        const editorMock = {
            doc: createDocument(),
            history: new History(createDocument()),
            onChange: () => {},
            selection: new Set(),
            invalidate: () => {},
            getSession: () => ({ history: new History(createDocument()), viewport: null, memory: {} }),
            setSession: () => {},
            zoomExtents: () => {},
            log: () => {},
        };
        const rootMock = { dataset: { storageScope: 'test' }, querySelectorAll: () => [], querySelector: () => null, appendChild: () => {} };
        const tabManager = new TabManager(editorMock, rootMock);
        const list = fakeEl();
        list.innerHTML = '';
        tabManager.list = list;
        const doc = { ...createDocument(), name: 'LOTE 205.dwg', filePath: '/tmp/LOTE 205.dwg' };
        const tab = tabManager.add(doc);
        tabManager.activeId = null;
        const renderedTab = () => { list.children = []; tabManager.render(); return list.children.find((c) => c.children[0].textContent === 'LOTE 205.dwg'); };

        assert.doesNotMatch(renderedTab().className, /is-dirty/);
        tab.session.history.commit('Linha', addEntities(doc, [{ type: 'line', start: { x: 0, y: 0 }, end: { x: 1, y: 0 } }]));
        const dirtyEl = renderedTab();
        assert.match(dirtyEl.className, /is-dirty/);
        assert.match(dirtyEl.children[1].attrs['aria-label'], /não salvas/);
        tab.session.history.markClean();
        assert.doesNotMatch(renderedTab().className, /is-dirty/);
    } finally {
        globalThis.document = prevDocument;
    }
});

function makeSaveAllManager(saveBehavior) {
    let current = null;
    const editorMock = {
        get doc() { return current?.present; },
        history: null,
        onChange: () => {},
        selection: new Set(),
        invalidate: () => {},
        getSession: () => ({ history: editorMock.history, viewport: null, memory: {} }),
        setSession: (session) => { editorMock.history = session.history; current = session.history; },
        zoomExtents: () => {},
        log: () => {},
        runCommand: async (name) => {
            assert.equal(name, 'SAVE');
            saveBehavior(editorMock.history);
        },
    };
    const rootMock = { dataset: { storageScope: 'test' }, querySelectorAll: () => [], querySelector: () => null, appendChild: () => {} };
    const tabs = new TabManager(editorMock, rootMock);
    const open = (name) => {
        const doc = { ...createDocument(), name, filePath: `/tmp/${name}` };
        const tab = tabs.add(doc);
        tab.session.history.commit('Linha', addEntities(doc, [{ type: 'line', start: { x: 0, y: 0 }, end: { x: 1, y: 0 } }]));
        return tab;
    };
    return { tabs, open };
}

test('TabManager.saveAllDirty: salva todas as abas sujas e volta para a aba ativa', async () => {
    const { tabs, open } = makeSaveAllManager((history) => history.markClean());
    const a = open('a.dwg');
    const b = open('b.dwg');
    const clean = tabs.add({ ...createDocument(), name: 'limpo.dwg', filePath: '/tmp/limpo.dwg' });
    assert.equal(tabs.tabs.filter((t) => tabs.isTabDirty(t)).length, 2);

    const result = await tabs.saveAllDirty();

    assert.deepEqual(result, { saved: 2, failed: null });
    assert.equal(tabs.isTabDirty(a), false);
    assert.equal(tabs.isTabDirty(b), false);
    assert.equal(tabs.activeId, clean.id, 'Deve voltar para a aba que estava ativa');
});

test('TabManager.saveAllDirty: para na aba cujo salvamento foi cancelado', async () => {
    let calls = 0;
    const { tabs, open } = makeSaveAllManager((history) => {
        calls += 1;
        if (calls === 1) history.markClean();
    });
    open('a.dwg');
    const b = open('b.dwg');
    open('c.dwg');

    const result = await tabs.saveAllDirty();

    assert.deepEqual(result, { saved: 1, failed: 'b.dwg' });
    assert.equal(calls, 2, 'Não deve tentar salvar depois da falha');
    assert.equal(tabs.isTabDirty(b), true);
});

// Diálogo de fechar com alterações: nome e tipo escolhidos ali chegam ao SAVEAS como [{ name, format }].
function saveTargetEditor(initial, extra = {}) {
    const history = new History(initial);
    history.commit('Círculo', addEntities(initial, [{ type: 'circle', center: { x: 5, y: 5 }, radius: 2 }]));
    const editor = {
        get doc() { return history.present; },
        history,
        tabs: { render: () => {}, save: () => {} },
        viewport: null,
        setDocumentName: (name, filePath) => {
            const next = { ...history.present, name };
            if (filePath !== undefined) next.filePath = filePath;
            history.replace(next);
        },
        getString: async () => { throw new Error('não deve perguntar o nome de novo'); },
        log: () => {},
        ...extra,
    };
    return editor;
}

test('SAVEAS com nome e tipo do diálogo no Desktop: abre o seletor na mesma pasta com o nome novo', async () => {
    let dialogOptions = null;
    let savedPath = null;
    globalThis.window = {
        desktopBridge: {
            saveFile: async (path) => { savedPath = path; },
            showSaveDialog: async (options) => { dialogOptions = options; return '/Users/usuario/Desenhos/flange-02.dxf'; },
        },
    };
    try {
        const editor = saveTargetEditor({ ...createDocument(), name: 'flange.dxf', filePath: '/Users/usuario/Desenhos/flange.dxf' });
        await COMMANDS.SAVEAS.run(editor, [{ name: 'flange-02', format: 'dxf' }]);
        assert.equal(dialogOptions.defaultPath, '/Users/usuario/Desenhos/flange-02.dxf');
        assert.deepEqual(dialogOptions.filters[0].extensions, ['dxf']);
        assert.equal(savedPath, '/Users/usuario/Desenhos/flange-02.dxf');
        assert.equal(editor.doc.name, 'flange-02.dxf');
        assert.equal(editor.history.isDirty(), false);
    } finally {
        delete globalThis.window;
    }
});

test('SAVEAS com tipo DWG escolhido no diálogo: grava DWG e o próximo SAVE continua em DWG', async () => {
    let dialogOptions = null;
    let saved = null;
    globalThis.window = {
        desktopBridge: {
            saveFile: async (path, content) => { saved = { path, content }; },
            showSaveDialog: async (options) => { dialogOptions = options; return 'peca.dwg'; },
        },
    };
    try {
        const editor = saveTargetEditor({ ...createDocument(), name: 'Sem título.dxf', filePath: null });
        await COMMANDS.SAVEAS.run(editor, [{ name: 'peca', format: 'dwg' }]);
        assert.equal(dialogOptions.defaultPath, 'peca.dwg');
        assert.deepEqual(dialogOptions.filters[0].extensions, ['dwg']);
        assert.ok(saved.content instanceof Uint8Array, 'conteúdo DWG binário');
        assert.equal(editor.doc.name, 'peca.dwg');
        assert.equal(editor.doc.sourceFormat, 'dwg');
    } finally {
        delete globalThis.window;
    }
});

test('SAVEAS com nome e tipo do diálogo na Web: baixa direto, sem perguntar o nome', async () => {
    const downloads = [];
    const editor = saveTargetEditor(
        { ...createDocument(), name: 'chapa.dwg', sourceFormat: 'dwg', filePath: null },
        { downloadText: (content, name) => downloads.push({ content, name }) },
    );
    await COMMANDS.SAVEAS.run(editor, [{ name: 'chapa final.dwg', format: 'dxf' }]);
    assert.equal(downloads.length, 1);
    assert.equal(downloads[0].name, 'chapa final.dxf');
    assert.ok(downloads[0].content.includes('SECTION'));
    assert.equal(editor.doc.name, 'chapa final.dxf');
    assert.equal(editor.doc.sourceFormat, 'dxf');
    assert.equal(editor.history.isDirty(), false);
});

// Gravação fora da thread principal: a tela segue livre enquanto o disco responde.
function slowBridge() {
    let finish;
    const pending = new Promise((resolve) => { finish = resolve; });
    return { finish, bridge: { saveFile: () => pending, showSaveDialog: async () => '/rede/peca.dwg' } };
}

function savedDrawing() {
    const doc = { ...createDocument(), name: 'peca.dwg', filePath: '/rede/peca.dwg', sourceFormat: 'dwg' };
    return saveTargetEditor(doc);
}

test('SAVE lento: edição feita durante a gravação continua pendente de salvar', async () => {
    const { finish, bridge } = slowBridge();
    globalThis.window = { desktopBridge: bridge };
    try {
        const editor = savedDrawing();
        editor.history.commit('antes', addEntities(editor.doc, [{ type: 'line', start: { x: 0, y: 0 }, end: { x: 1, y: 0 } }]));
        const saving = COMMANDS.SAVE.run(editor);
        await new Promise((resolve) => setTimeout(resolve, 50));
        editor.history.commit('durante', addEntities(editor.doc, [{ type: 'line', start: { x: 0, y: 1 }, end: { x: 1, y: 1 } }]));
        finish(null);
        await saving;
        assert.equal(editor.history.isDirty(), true, 'a segunda linha não foi gravada');
        editor.history.undo();
        assert.equal(editor.history.isDirty(), false, 'o ponto gravado é o de quando a gravação começou');
    } finally {
        delete globalThis.window;
    }
});

test('SAVEAS lento: trocar de aba durante a gravação não mexe na aba nova', async () => {
    const { finish, bridge } = slowBridge();
    globalThis.window = { desktopBridge: bridge };
    try {
        const editor = saveTargetEditor({ ...createDocument(), name: 'Sem título.dwg', filePath: null, sourceFormat: 'dwg' });
        const original = editor.history;
        original.commit('antes', addEntities(editor.doc, [{ type: 'line', start: { x: 0, y: 0 }, end: { x: 1, y: 0 } }]));
        const saving = COMMANDS.SAVEAS.run(editor);
        await new Promise((resolve) => setTimeout(resolve, 50));
        const other = new History({ ...createDocument(), name: 'outra.dxf', filePath: '/rede/outra.dxf' });
        other.commit('edição', addEntities(other.present, [{ type: 'line', start: { x: 0, y: 0 }, end: { x: 2, y: 0 } }]));
        editor.history = other;
        finish(null);
        await saving;
        assert.equal(other.present.filePath, '/rede/outra.dxf');
        assert.equal(other.isDirty(), true);
        assert.equal(original.present.filePath, '/rede/peca.dwg');
        assert.equal(original.isDirty(), false);
    } finally {
        delete globalThis.window;
    }
});

const raster = { type: 'image', id: 'photo', layer: '0', position: { x: 12, y: -8 }, width: 40, height: 75, rotation: 0.3, opacity: 0.6, src: 'data:image/png;base64,aGVsbG8=', name: 'foto.png' };

test('Ctrl+S preserva foto e vetores no arquivo nativo, sem bloco, na web', async () => {
    const { tracoToDocument } = await import('../src/cad/traco-file.js');
    let downloaded;
    const editor = saveTargetEditor({ ...createDocument(), name: 'peca.dxf', entities: [raster] }, {
        downloadText: (content, name) => { downloaded = { content, name }; },
    });
    await COMMANDS.SAVE.run(editor);
    assert.equal(downloaded.name, 'peca.traco');
    const { doc } = tracoToDocument(downloaded.content);
    assert.equal(doc.mode, undefined);
    assert.deepEqual(doc.entities.find(e => e.type === 'image'), raster);
    assert.equal(doc.entities.filter(e => e.type === 'circle').length, 1);
});

test('Ctrl+S com foto não sobrescreve DXF/DWG com JSON; cancelamento preserva documento', async () => {
    const previous = globalThis.window;
    try {
        for (const ext of ['dxf', 'dwg']) {
            let writes = 0;
            let options;
            globalThis.window = { desktopBridge: {
                showSaveDialog: async value => { options = value; return null; },
                saveFile: async () => { writes++; },
            } };
            const editor = saveTargetEditor({ ...createDocument(), name: `peca.${ext}`, filePath: `/desenhos/peca.${ext}`, entities: [raster] });
            await COMMANDS.SAVE.run(editor);
            assert.equal(options.defaultPath, '/desenhos/peca.traco');
            assert.equal(writes, 0);
            assert.equal(editor.doc.filePath, `/desenhos/peca.${ext}`);
            assert.equal(editor.history.isDirty(), true);
        }
    } finally { globalThis.window = previous; }
});

test('arquivo nativo preserva imagem em bloco, definição e vista ao reabrir', async () => {
    const { saveFormatOf } = await import('../src/cad/commands.js');
    const { documentToTraco, tracoToDocument } = await import('../src/cad/traco-file.js');
    const doc = { ...createDocument(), blocks: { FOTO: { name: 'FOTO', base: { x: 0, y: 0 }, entities: [raster] } }, entities: [{ id: 'block', type: 'insert', name: 'FOTO', position: { x: 0, y: 0 }, rotation: 1 }], view: { center: { x: 30, y: 50 }, height: 200 } };
    assert.equal(saveFormatOf(doc), 'traco');
    const back = tracoToDocument(documentToTraco(doc)).doc;
    assert.deepEqual(back.blocks, doc.blocks);
    assert.deepEqual(back.view, doc.view);
    assert.deepEqual(back.entities, doc.entities);
    assert.equal(saveFormatOf(createDocument()), 'dxf');
});

test('desktop salva imagem em .traco e próximo Ctrl+S reutiliza o destino nativo', async () => {
    const previous = globalThis.window;
    const writes = [];
    let dialogs = 0;
    try {
        globalThis.window = { desktopBridge: {
            showSaveDialog: async () => { dialogs++; return '/desenhos/foto.traco'; },
            saveFile: async (path, content) => { writes.push({ path, content }); },
        } };
        const editor = saveTargetEditor({ ...createDocument(), name: 'foto.dxf', filePath: '/desenhos/foto.dxf', entities: [raster] });
        await COMMANDS.SAVE.run(editor);
        assert.equal(editor.doc.filePath, '/desenhos/foto.traco');
        await COMMANDS.SAVE.run(editor);
        assert.equal(dialogs, 1);
        assert.equal(writes.length, 2);
        assert.ok(writes.every(w => w.path.endsWith('.traco') && Object.values(JSON.parse(w.content).imagens).includes(raster.src)));
    } finally { globalThis.window = previous; }
});

test('edição durante otimização da foto não é marcada salva nem entra no arquivo em andamento', async()=>{
    const previousImage=globalThis.Image,previousDocument=globalThis.document;
    let finish,started;
    const decoding=new Promise(r=>{started=r;});
    globalThis.Image=class {naturalWidth=4000;naturalHeight=3000;async decode(){started();await new Promise(r=>{finish=r;});}};
    globalThis.document={createElement:()=>({getContext:()=>({drawImage(){}}),toDataURL:()=> 'data:image/jpeg;base64,small'})};
    try {
        let content;
        const editor=saveTargetEditor({...createDocument(),name:'photo.traco',entities:[{...raster,src:'data:image/jpeg;base64,/9j/'+ 'A'.repeat(1400000)}]}, {downloadText:text=>{content=text;}});
        const saving=COMMANDS.SAVE.run(editor);await decoding;
        editor.history.commit('Nova linha',addEntities(editor.doc,[{type:'line',start:{x:0,y:0},end:{x:1,y:1}}]));
        finish();await saving;
        assert.equal(editor.history.isDirty(),true);
        assert.equal(JSON.parse(content).anotacoes.some(e=>e.type==='line'),false);
    } finally {globalThis.Image=previousImage;globalThis.document=previousDocument;}
});

test('SAVEAS DXF do modal grava o modelo com o mesmo nome, sem cópia -modelo, e libera o fechamento', async () => {
    const { parseDxf } = await import('../src/cad/dxf.js');
    const modelLine = { type: 'line', start: { x: 0, y: 0 }, end: { x: 31, y: 0 }, layer: '0' };
    const sheetLine = { ...modelLine, end: { x: 99, y: 0 } };
    const history = new History({ ...createDocument(), name: 'peca.dxf' });
    history.commit('editar', { ...history.present, entities: [modelLine], layouts: [{ name: 'Folha', entities: [sheetLine] }] });
    const output = [];
    let doc = { ...history.present, entities: [sheetLine] };
    const editor = {
        history, get doc() { return doc; }, log() {},
        setDocumentName: (name, filePath) => { history.replace({ ...history.present, name, filePath }); },
        downloadText: (...args) => output.push(args),
    };
    await COMMANDS.SAVEAS.run(editor, [{ name: 'peca', format: 'dxf', modelCopy: true }]);
    assert.equal(output.length, 1);
    assert.equal(output[0][1], 'peca.dxf');
    assert.deepEqual(parseDxf(output[0][0]).entities.map(e => e.end.x), [31]);
    assert.equal(history.isDirty(), false);
    assert.equal(history.present.name, 'peca.dxf');
});

test('SAVEAS DXF do modal no desktop aponta para o DXF original e grava por cima dele', async () => {
    const previous = globalThis.window;
    const writes = [];
    let dialog = null;
    globalThis.window = { desktopBridge: {
        isDesktop: true,
        showSaveDialog: async (options) => { dialog = options; return options.defaultPath; },
        saveFile: async (path, content) => { writes.push({ path, content }); return true; },
    } };
    try {
        const modelLine = { type: 'line', start: { x: 0, y: 0 }, end: { x: 7, y: 0 }, layer: '0' };
        const original = 'C:\\Pecas\\0017 - TUBO 02(2).dxf';
        const history = new History({ ...createDocument(), name: '0017 - TUBO 02(2).dxf', filePath: original });
        history.commit('editar', { ...history.present, entities: [modelLine], layouts: [{ name: 'Folha', entities: [] }] });
        const logs = [];
        const editor = {
            history, get doc() { return history.present; }, log: (m) => logs.push(m),
            tabs: { render() {}, save() {} },
            setDocumentName: (name, filePath) => { history.replace({ ...history.present, name, filePath }); },
        };
        await COMMANDS.SAVEAS.run(editor, [{ name: '0017 - TUBO 02(2)', format: 'dxf', modelCopy: true }]);
        assert.equal(dialog.defaultPath, original);
        assert.deepEqual(writes.map(w => w.path), [original]);
        assert.equal(history.isDirty(), false);
        assert.equal(history.present.filePath, original);
        assert.ok(logs.some(m => /folhas não foram gravadas/.test(m)));
    } finally { globalThis.window = previous; }
});
