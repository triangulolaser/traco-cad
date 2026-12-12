mod fileops;
mod fonts;

use serde::Serialize;
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{Emitter, Manager};
#[cfg(any(target_os = "macos", target_os = "ios"))]
use tauri::RunEvent;

#[derive(Clone, Serialize)]
pub struct OpenedFile {
    pub path: String,
    pub name: String,
    pub bytes: Vec<u8>,
}

#[derive(Default)]
pub struct PendingFilesState(pub Mutex<Vec<OpenedFile>>);

/// Links traco-cad://open recebidos antes de a janela estar pronta.
#[derive(Default)]
pub struct PendingLinksState(pub Mutex<Vec<String>>);

/// Arquivos abertos em abas ficam com um handle de leitura sem
/// FILE_SHARE_DELETE: no Windows o Explorer não consegue apagar, mover nem
/// renomear e avisa que o arquivo está aberto no Traço. Salvar continua
/// funcionando porque o handle compartilha leitura e escrita.
#[derive(Default)]
pub struct FileLocksState(pub Mutex<std::collections::HashMap<String, std::fs::File>>);

fn open_lock_handle(path: &str) -> std::io::Result<std::fs::File> {
    let mut opts = std::fs::OpenOptions::new();
    opts.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        // FILE_SHARE_READ | FILE_SHARE_WRITE, sem FILE_SHARE_DELETE.
        opts.share_mode(0x1 | 0x2);
    }
    opts.open(path)
}

/// Recebe a lista completa de caminhos das abas abertas: trava os novos e
/// solta os que saíram (aba fechada, Salvar como para outro caminho).
#[tauri::command]
fn sync_file_locks(paths: Vec<String>, state: tauri::State<'_, FileLocksState>) {
    let mut locks = state.0.lock().unwrap();
    let wanted: std::collections::HashSet<String> = paths.into_iter().filter(|p| !p.is_empty()).collect();
    locks.retain(|p, _| wanted.contains(p));
    for p in wanted {
        if locks.contains_key(&p) {
            continue;
        }
        if let Ok(f) = open_lock_handle(&p) {
            locks.insert(p, f);
        }
    }
}

#[derive(Clone, Serialize)]
pub struct DragOutcome {
    pub result: String,
}

/// No Windows o arraste sai de uma cópia local em %TEMP%: o shell do Windows não monta o
/// objeto de arraste de caminho de rede (unidade mapeada ou \\servidor) e o crate entra em pânico.
#[cfg(target_os = "windows")]
fn drag_source_path(path: &str) -> Result<PathBuf, String> {
    let src = std::path::Path::new(path);
    let name = src.file_name().ok_or_else(|| "Caminho sem nome de arquivo.".to_string())?;
    let dir = std::env::temp_dir().join("traco-arraste");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let local = dir.join(name);
    std::fs::copy(src, &local).map_err(|e| e.to_string())?;
    Ok(local)
}

#[cfg(not(target_os = "windows"))]
fn drag_source_path(path: &str) -> Result<PathBuf, String> {
    let p = PathBuf::from(path);
    if !p.is_file() {
        return Err("Arquivo não encontrado.".to_string());
    }
    Ok(p)
}

/// Balão do WBLOCK: arrasta o arquivo gravado para fora do Traço. Qualquer pânico do arraste
/// nativo vira erro devolvido ao JavaScript, sem derrubar o aplicativo.
#[tauri::command]
async fn start_file_drag(
    app: tauri::AppHandle,
    window: tauri::Window,
    path: String,
    image: Vec<u8>,
    on_event: tauri::ipc::Channel<DragOutcome>,
) -> Result<(), String> {
    let local = off_main_thread(move || drag_source_path(&path)).await?;
    let (tx, rx) = std::sync::mpsc::channel::<Result<(), String>>();
    app.run_on_main_thread(move || {
        let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| -> Result<(), String> {
            #[cfg(target_os = "linux")]
            let target = window.gtk_window().map_err(|e| e.to_string())?;
            #[cfg(not(target_os = "linux"))]
            let target = window.clone();
            let channel = on_event.clone();
            drag::start_drag(
                &target,
                drag::DragItem::Files(vec![local]),
                drag::Image::Raw(image),
                move |result, _pos| {
                    let result = match result {
                        drag::DragResult::Dropped => "dropped",
                        drag::DragResult::Cancel => "cancel",
                    };
                    let _ = channel.send(DragOutcome { result: result.to_string() });
                },
                drag::Options::default(),
            )
            .map_err(|e| e.to_string())
        }));
        let _ = tx.send(match outcome {
            Ok(r) => r,
            Err(_) => Err("Falha interna no arraste do sistema.".to_string()),
        });
    })
    .map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || rx.recv().unwrap_or_else(|_| Err("Arraste interrompido.".to_string())))
        .await
        .map_err(|e| e.to_string())?
}

/// "Mostrar na pasta" do balão do WBLOCK: abre o gerenciador de arquivos com o arquivo marcado.
#[tauri::command]
fn reveal_in_folder(path: String) -> Result<(), String> {
    let p = std::path::Path::new(&path);
    if !p.exists() {
        return Err("Arquivo não encontrado.".to_string());
    }
    #[cfg(target_os = "windows")]
    let result = std::process::Command::new("explorer").arg(format!("/select,{}", path)).spawn();
    #[cfg(target_os = "macos")]
    let result = std::process::Command::new("open").arg("-R").arg(&path).spawn();
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    let result = std::process::Command::new("xdg-open")
        .arg(p.parent().unwrap_or(std::path::Path::new("/")))
        .spawn();
    result.map(|_| ()).map_err(|e| e.to_string())
}

#[tauri::command]
fn get_pending_open_files(state: tauri::State<'_, PendingFilesState>) -> Vec<OpenedFile> {
    std::mem::take(&mut *state.0.lock().unwrap())
}

#[tauri::command]
fn get_pending_open_links(state: tauri::State<'_, PendingLinksState>) -> Vec<String> {
    std::mem::take(&mut *state.0.lock().unwrap())
}

// Comando síncrono do Tauri roda na thread principal e para a tela enquanto o disco responde.
async fn off_main_thread<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn write_file(path: String, contents: String) -> Result<Option<String>, String> {
    off_main_thread(move || fileops::save(std::path::Path::new(&path), contents.as_bytes())).await
}

#[tauri::command]
async fn write_file_binary(path: String, bytes: Vec<u8>) -> Result<Option<String>, String> {
    off_main_thread(move || fileops::save(std::path::Path::new(&path), &bytes)).await
}

#[tauri::command]
async fn file_exists(path: String) -> Result<bool, String> {
    off_main_thread(move || fileops::file_exists(std::path::Path::new(&path))).await
}

#[tauri::command]
async fn read_file_text(path: String) -> Result<String, String> {
    off_main_thread(move || std::fs::read_to_string(&path).map_err(|e| e.to_string())).await
}

#[tauri::command]
async fn read_file_binary(path: String) -> Result<Vec<u8>, String> {
    off_main_thread(move || std::fs::read(&path).map_err(|e| e.to_string())).await
}

#[tauri::command]
fn convert_dwg_to_dxf(path: Option<String>, bytes: Option<Vec<u8>>) -> Result<String, String> {
    let candidates = [
        "/opt/homebrew/bin/dwg2dxf",
        "/usr/local/bin/dwg2dxf",
        "dwg2dxf",
    ];
    let mut binary_path = None;
    for cand in candidates {
        if cand.starts_with('/') {
            if std::path::Path::new(cand).is_file() {
                binary_path = Some(cand.to_string());
                break;
            }
        } else if let Ok(output) = std::process::Command::new("which").arg(cand).output() {
            if output.status.success() {
                let found = String::from_utf8_lossy(&output.stdout).trim().to_string();
                if !found.is_empty() {
                    binary_path = Some(found);
                    break;
                }
            }
        }
    }

    let bin = binary_path.ok_or_else(|| {
        "Utilitário de conversão DWG (dwg2dxf / LibreDWG) não encontrado no sistema. Instale via 'brew install libredwg'.".to_string()
    })?;

    let temp_dir = std::env::temp_dir().join(format!("traco_dwg_{}", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis()));
    std::fs::create_dir_all(&temp_dir).map_err(|e| e.to_string())?;

    let input_path = if let Some(p) = path {
        if std::path::Path::new(&p).is_file() {
            PathBuf::from(p)
        } else if let Some(b) = bytes {
            let tmp_in = temp_dir.join("input.dwg");
            std::fs::write(&tmp_in, b).map_err(|e| e.to_string())?;
            tmp_in
        } else {
            return Err("Arquivo DWG não encontrado no caminho especificado.".to_string());
        }
    } else if let Some(b) = bytes {
        let tmp_in = temp_dir.join("input.dwg");
        std::fs::write(&tmp_in, b).map_err(|e| e.to_string())?;
        tmp_in
    } else {
        return Err("Nenhum dado ou caminho de arquivo DWG fornecido.".to_string());
    };

    let output_path = temp_dir.join("output.dxf");

    let output = std::process::Command::new(&bin)
        .arg("-y")
        .arg("-o")
        .arg(&output_path)
        .arg(&input_path)
        .output()
        .map_err(|e| format!("Falha ao executar dwg2dxf: {}", e))?;

    if !output_path.is_file() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let stdout = String::from_utf8_lossy(&output.stdout);
        let _ = std::fs::remove_dir_all(&temp_dir);
        return Err(format!("dwg2dxf não gerou o DXF de saída. Erro: {} {}", stderr, stdout));
    }

    let dxf_content = std::fs::read_to_string(&output_path).map_err(|e| e.to_string())?;
    let _ = std::fs::remove_dir_all(&temp_dir);

    if !dxf_content.contains("SECTION") || !dxf_content.contains("EOF") {
        return Err("O arquivo DXF gerado a partir do DWG é inválido ou incompleto.".to_string());
    }

    Ok(dxf_content)
}

#[derive(Serialize)]
pub struct CadClipboard {
    pub seq: u32,
    pub format: Option<String>,
    pub bytes: Option<Vec<u8>>,
}

/// Lê o DWG que SolidWorks, BricsCAD e AutoCAD põem na área de transferência do Windows
/// (formatos registrados "AutoCAD.rNN": o arquivo DWG inteiro, a partir de "AC10").
/// `seq` muda a cada cópia no sistema; serve para saber se a cópia é posterior à interna do Traço.
#[cfg(windows)]
#[tauri::command]
fn read_cad_clipboard() -> CadClipboard {
    use windows_sys::Win32::System::DataExchange::*;
    use windows_sys::Win32::System::Memory::{GlobalLock, GlobalSize, GlobalUnlock};
    unsafe {
        let seq = GetClipboardSequenceNumber();
        let mut out = CadClipboard { seq, format: None, bytes: None };
        if OpenClipboard(std::ptr::null_mut()) == 0 {
            return out;
        }
        let mut best: Option<(u32, u32, String)> = None;
        let mut fmt = 0u32;
        loop {
            fmt = EnumClipboardFormats(fmt);
            if fmt == 0 { break; }
            let mut buf = [0u16; 256];
            let n = GetClipboardFormatNameW(fmt, buf.as_mut_ptr(), buf.len() as i32);
            if n <= 0 { continue; }
            let name = String::from_utf16_lossy(&buf[..n as usize]);
            if let Some(rev) = name.strip_prefix("AutoCAD.r").and_then(|r| r.parse::<u32>().ok()) {
                if best.as_ref().map_or(true, |b| rev > b.0) {
                    best = Some((rev, fmt, name));
                }
            }
        }
        if let Some((_, fmt, name)) = best {
            let h = GetClipboardData(fmt);
            if !h.is_null() {
                let size = GlobalSize(h as _);
                let p = GlobalLock(h as _) as *const u8;
                if !p.is_null() && size >= 6 {
                    let data = std::slice::from_raw_parts(p, size).to_vec();
                    if data.starts_with(b"AC10") {
                        out.format = Some(name);
                        out.bytes = Some(data);
                    }
                }
                if !p.is_null() { GlobalUnlock(h as _); }
            }
        }
        CloseClipboard();
        out
    }
}

#[tauri::command]
fn read_cad_clipboard_seq() -> u32 {
    #[cfg(windows)]
    unsafe { windows_sys::Win32::System::DataExchange::GetClipboardSequenceNumber() }
    #[cfg(not(windows))]
    0
}

#[cfg(not(windows))]
#[tauri::command]
fn read_cad_clipboard() -> CadClipboard {
    CadClipboard { seq: 0, format: None, bytes: None }
}

fn read_and_dispatch_file(app_handle: &tauri::AppHandle, path: PathBuf) {
    if !path.is_file() {
        return;
    }
    if let Ok(bytes) = std::fs::read(&path) {
        let name = path
            .file_name()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| "desenho.dxf".to_string());
        let file = OpenedFile {
            path: path.to_string_lossy().to_string(),
            name,
            bytes,
        };

        // A fila é a única entrega; o evento só avisa a janela para esvaziá-la. Com o conteúdo também
        // no evento, o mesmo desenho poderia chegar duas vezes durante o arranque.
        if let Some(state) = app_handle.try_state::<PendingFilesState>() {
            state.0.lock().unwrap().push(file);
        }
        let _ = app_handle.emit("file-opened", ());
    }
}

/// O Windows e o Linux entregam traco-cad://... como argumento do processo; o esquema
/// não diferencia maiúsculas.
fn is_open_link(arg: &str) -> bool {
    const PREFIX: &str = "traco-cad://";
    arg.get(..PREFIX.len()).is_some_and(|head| head.eq_ignore_ascii_case(PREFIX))
}

/// Argumentos do processo (arranque ou segunda instância): links traco-cad:// e arquivos da associação.
fn dispatch_args(app: &tauri::AppHandle, args: impl Iterator<Item = String>, cwd: &std::path::Path) {
    for arg in args {
        if is_open_link(&arg) {
            dispatch_open_link(app, arg);
            continue;
        }
        // O .desktop do Linux usa %U: o gerenciador de arquivos manda file:///...
        let path = match tauri::Url::parse(&arg) {
            Ok(url) if url.scheme() == "file" => url.to_file_path().unwrap_or_default(),
            _ => PathBuf::from(arg),
        };
        // join devolve o próprio caminho quando ele já é absoluto.
        read_and_dispatch_file(app, cwd.join(path));
    }
}

/// Desenho entregue por link traco-cad://open (o conteúdo vai no próprio link
/// e é decodificado pela janela). Também traz a janela para a frente.
fn dispatch_open_link(app_handle: &tauri::AppHandle, link: String) {
    if let Some(state) = app_handle.try_state::<PendingLinksState>() {
        state.0.lock().unwrap().push(link);
    }
    let _ = app_handle.emit("link-opened", ());
    if let Some(window) = app_handle.webview_windows().values().next() {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut builder = tauri::Builder::default();

    // Instância única: abrir outro arquivo pelo Explorer/Finder com o Traço
    // já aberto entrega o arquivo à janela existente (vira uma aba nova) em
    // vez de subir outro processo com outra janela.
    #[cfg(desktop)]
    {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
            dispatch_args(app, argv.into_iter().skip(1), std::path::Path::new(&cwd));
            if let Some(window) = app.webview_windows().values().next() {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }));
    }

    let app = builder
        .plugin(tauri_plugin_deep_link::init())
        .manage(PendingFilesState::default())
        .manage(FileLocksState::default())
        .manage(PendingLinksState::default())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![fonts::list_system_fonts, fonts::read_system_font, fonts::system_text_outlines, get_pending_open_files, get_pending_open_links, write_file, write_file_binary, file_exists, read_file_text, read_file_binary, convert_dwg_to_dxf, read_cad_clipboard, read_cad_clipboard_seq, sync_file_locks, reveal_in_folder, start_file_drag])
        .setup(|app| {
            #[cfg(desktop)]
            {
                app.handle().plugin(tauri_plugin_updater::Builder::new().build())?;
                app.handle().plugin(tauri_plugin_process::init())?;
            }

            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .build(),
                )?;
            }

            // AppImage e execução fora do instalador: registra traco-cad:// para o usuário atual.
            // .deb, .msi e setup.exe já registram na instalação; falha aqui não impede abrir o app.
            #[cfg(any(windows, target_os = "linux"))]
            {
                use tauri_plugin_deep_link::DeepLinkExt;
                if let Err(e) = app.deep_link().register_all() {
                    eprintln!("Traço: não registrou traco-cad:// ({e})");
                }
            }

            // Captura arquivos e links passados como argumentos CLI na inicialização:
            dispatch_args(app.handle(), std::env::args().skip(1), &std::env::current_dir().unwrap_or_default());

            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while running tauri application");

    // RunEvent::Opened só existe no macOS/iOS; no Windows e no Linux o arquivo ou
    // link chega como argumento de linha de comando (dispatch_args no setup acima).
    app.run(|_app_handle, _event| {
        if matches!(_event, tauri::RunEvent::Exit) {
            fileops::wait_for_pending_save();
        }
        #[cfg(any(target_os = "macos", target_os = "ios"))]
        if let RunEvent::Opened { urls } = _event {
            for url in urls {
                if url.scheme() == "traco-cad" {
                    dispatch_open_link(_app_handle, url.to_string());
                } else if let Ok(path) = url.to_file_path() {
                    read_and_dispatch_file(_app_handle, path);
                }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::is_open_link;

    #[test]
    fn reconhece_link_do_traco_nos_argumentos() {
        assert!(is_open_link("traco-cad://open?name=a.dxf&z=abc"));
        assert!(is_open_link("traco-cad://open/?name=a.dxf&z=abc"));
        assert!(is_open_link("TRACO-CAD://open?z=abc"));
        for arg in ["/home/a/peça.dxf", "C:\\a\\b.dxf", "traco-cad", "traco-cad.dxf", "https://open", "çççççççç", ""] {
            assert!(!is_open_link(arg), "{arg}");
        }
    }
}
