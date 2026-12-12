import './styles/desktop.css';
import './cad.js';
import { invoke, Channel } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { save as tauriSaveDialog, open as tauriOpenDialog } from '@tauri-apps/plugin-dialog';
import { initToolbarMenu } from './toolbar-menu.js';
import { initDesktopUpdates } from './updater.js';
import { parseDesktopOpenLink } from './cad/desktop-link.js';

console.log('Traço CAD Desktop inicializado.');

window.desktopBridge = {
    isDesktop: true,
    readSystemFont(style) { return invoke('read_system_font', style); },
    async systemTextOutlines(style) {
        if (['Liberation Sans','Liberation Serif','Liberation Mono'].includes(style.family)) {
            const suffix=style.bold ? (style.italic?'BoldItalic':'Bold') : (style.italic?'Italic':'Regular');
            const response=await fetch(`/fonts/liberation/${style.family.replaceAll(' ','')}-${suffix}.ttf`);
            if(!response.ok)throw new Error('Fonte incorporada indisponível.');
            style={...style,bytes:Array.from(new Uint8Array(await response.arrayBuffer()))};
        }
        return invoke('system_text_outlines', style);
    },
    listSystemFonts() { return invoke('list_system_fonts'); },
    async saveFile(path, contents) {
        if (typeof contents === 'string') {
            return invoke('write_file', { path, contents });
        }
        const u8Array = contents instanceof Uint8Array ? Array.from(contents) : Array.from(new Uint8Array(contents));
        return invoke('write_file_binary', { path, bytes: u8Array });
    },
    async saveFileBinary(path, bytes) {
        const u8Array = bytes instanceof Uint8Array ? Array.from(bytes) : Array.from(new Uint8Array(bytes));
        return invoke('write_file_binary', { path, bytes: u8Array });
    },
    async readFileText(path) {
        return invoke('read_file_text', { path });
    },
    async readFileBinary(path) {
        return invoke('read_file_binary', { path });
    },
    async fileExists(path) {
        return invoke('file_exists', { path });
    },
    async showSaveDialog(options = {}) {
        return tauriSaveDialog(options);
    },
    async showOpenDialog(options = {}) {
        return tauriOpenDialog(options);
    },
    async convertDwg(path, bytes) {
        const u8Array = bytes ? Array.from(new Uint8Array(bytes)) : null;
        return invoke('convert_dwg_to_dxf', { path: path || null, bytes: u8Array });
    },
    async readCadClipboard() {
        return invoke('read_cad_clipboard');
    },
    async clipboardSequence() {
        return (await invoke('read_cad_clipboard_seq')) ?? null;
    },
    async closeWindow() {
        return getCurrentWindow().destroy();
    },
    // Balão do WBLOCK: arrastar o arquivo gravado para fora do Traço como arquivo de verdade.
    async startFileDrag(path, pngDataUrl, onResult) {
        const onEvent = new Channel();
        onEvent.onmessage = (payload) => onResult?.(payload);
        const base64 = String(pngDataUrl).replace(/^data:image\/png;base64,/, '');
        const image = Array.from(atob(base64), (c) => c.charCodeAt(0));
        return invoke('start_file_drag', { path, image, onEvent });
    },
    async revealInFolder(path) {
        return invoke('reveal_in_folder', { path });
    },
};

function openOpenedFile(payload) {
    if (!payload || !payload.bytes || !payload.name) return;
    const uint8 = new Uint8Array(payload.bytes);
    const mime = payload.name.toLowerCase().endsWith('.dwg') ? 'image/vnd.dwg' : 'application/octet-stream';
    const file = new File([uint8], payload.name, { type: mime });
    if (payload.path) {
        file.filePath = payload.path;
    }

    const tryOpen = () => {
        const cad = window.tracoCad;
        if (cad && typeof cad.openFile === 'function' && cad.tabs && cad.tabsReady) {
            // Só depois de as abas salvas voltarem; antes disso o desenho ficaria em duas abas.
            cad.tabsReady.then(() => {
                if (typeof cad.openFiles === 'function') cad.openFiles([file], { filePath: payload.path });
                else cad.openFile(file, { filePath: payload.path });
            });
            return true;
        }
        return false;
    };

    if (!tryOpen()) {
        const interval = setInterval(() => {
            if (tryOpen()) clearInterval(interval);
        }, 50);
        setTimeout(() => clearInterval(interval), 5000);
    }
}

// 1. Desenho enviado por outra aplicação pelo link traco-cad://open (vira uma aba sem caminho em disco):
async function openOpenedLink(link) {
    try {
        const drawing = await parseDesktopOpenLink(link);
        if (!drawing) return;
        openOpenedFile({ path: '', name: drawing.name, bytes: new TextEncoder().encode(drawing.text) });
    } catch (err) {
        console.warn('[Tauri] Link de desenho inválido:', err);
    }
}

// 2. Arquivos e links entregues pelo sistema ficam numa fila no lado nativo; esvaziar a fila entrega
// cada um uma única vez, no arranque ou com o app já aberto:
async function drainPendingFiles() {
    try {
        const links = await invoke('get_pending_open_links');
        for (const link of links || []) openOpenedLink(link);
    } catch (err) {
        console.warn('[Tauri] Falha ao verificar links pendentes:', err);
    }
    try {
        const pending = await invoke('get_pending_open_files');
        if (Array.isArray(pending) && pending.length > 0) {
            console.log('[Tauri] Arquivos recebidos do sistema:', pending.length);
            for (const item of pending) {
                openOpenedFile(item);
            }
        }
    } catch (err) {
        console.warn('[Tauri] Falha ao verificar arquivos pendentes:', err);
    }
}

// 3. O evento só avisa que há item na fila. A primeira leitura vem depois dos ouvintes, para não perder
// o que chegar entre uma coisa e outra:
async function startPendingFiles() {
    try {
        await Promise.all([listen('file-opened', drainPendingFiles), listen('link-opened', drainPendingFiles)]);
    } catch (err) {
        console.warn('[Tauri] Falha ao ouvir aberturas do sistema:', err);
    }
    await drainPendingFiles();
}
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', startPendingFiles);
} else {
    startPendingFiles();
}

// 4. Arraste de arquivos do Explorer/Finder: o webview do Tauri intercepta o drop e entrega
// só os caminhos, então lemos cada arquivo e abrimos na fila do editor, um por aba.
getCurrentWebview()
    .onDragDropEvent(async (event) => {
        if (event.payload?.type !== 'drop') return;
        // Bloco do balão do WBLOCK solto de volta no desenho: insere como bloco no ponto.
        const ratio = window.devicePixelRatio || 1;
        const pos = event.payload.position;
        const paths = (event.payload.paths || []).filter((path) => !(pos && window.tracoCad?.dropExportedFile?.(path, pos.x / ratio, pos.y / ratio)));
        for (const path of paths) {
            try {
                const bytes = await invoke('read_file_binary', { path });
                const name = path.split(/[\\/]/).pop() || 'desenho.dxf';
                openOpenedFile({ path, name, bytes });
            } catch (err) {
                console.warn('[Tauri] Falha ao ler arquivo arrastado:', path, err);
            }
        }
    })
    .catch((err) => console.warn('[Tauri] Arraste de arquivos indisponível:', err));

// 5. X da janela e Alt+F4 passam pela mesma pergunta do Ctrl+F4: desenho com
// alteração pergunta se salva, e Cancelar mantém o Traço aberto.
getCurrentWindow()
    .onCloseRequested(async (event) => {
        const tabs = window.tracoCad?.tabs;
        if (!tabs?.requestQuit) return;
        event.preventDefault();
        await tabs.requestQuit();
    })
    .catch((err) => console.warn('[Tauri] Interceptação do fechamento indisponível:', err));

// 6. Trava dos arquivos abertos: enquanto houver aba com o arquivo, o Windows
// não deixa apagar, mover nem renomear pelo Explorer e avisa que está aberto no
// Traço. Conferido a cada segundo para pegar abrir, fechar e Salvar como.
let lockedPathsKey = null;
function syncFileLocks() {
    const tabs = window.tracoCad?.tabs;
    if (!tabs?.tabs) return;
    const paths = [...new Set(tabs.tabs.map((tab) => tabs.getTabDoc(tab)?.filePath).filter(Boolean))].sort();
    const key = paths.join('\n');
    if (key === lockedPathsKey) return;
    lockedPathsKey = key;
    invoke('sync_file_locks', { paths }).catch((err) => {
        lockedPathsKey = null;
        console.warn('[Tauri] Falha ao travar arquivos abertos:', err);
    });
}
setInterval(syncFileLocks, 1000);

// 7. Atualização automática: checa ao abrir e pelo botão da barra superior.
initDesktopUpdates();
initToolbarMenu(document);
