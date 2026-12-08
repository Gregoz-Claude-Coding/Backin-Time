// Coque Windows de Backin-Time : fenêtre WebView2, icône de notification, notifications, dialogues.
// Toute la logique (moteur de sauvegarde, planificateur, réglages) tourne dans le service Node (src/sidecar).
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Cursor, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

use base64::Engine as _;
use serde_json::{json, Value};
use tauri::image::Image;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, TrayIcon, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_notification::NotificationExt;
use tokio::sync::oneshot;

type Reply = Box<dyn FnOnce(Result<Value, String>) + Send>;

struct Host {
    stdin: Mutex<Option<ChildStdin>>,
    child: Mutex<Option<Child>>,
    pending: Mutex<HashMap<u64, oneshot::Sender<Result<Value, String>>>>,
    next: AtomicU64,
    tray: Mutex<Option<TrayIcon>>,
    icons: Mutex<HashMap<String, Image<'static>>>,
    quitting: AtomicBool,
}

static HOST: OnceLock<Arc<Host>> = OnceLock::new();

impl Host {
    fn write(&self, v: &Value) {
        if let Some(s) = self.stdin.lock().unwrap().as_mut() {
            let _ = writeln!(s, "{}", v);
            let _ = s.flush();
        }
    }
    fn evt(&self, name: &str, data: Value) {
        self.write(&json!({"t": "evt", "name": name, "data": data}));
    }
    fn kill(&self) {
        if let Some(c) = self.child.lock().unwrap().as_mut() {
            let _ = c.kill();
        }
    }
    fn icon(&self, path: &str) -> Result<Image<'static>, String> {
        let mut cache = self.icons.lock().unwrap();
        if let Some(i) = cache.get(path) {
            return Ok(i.clone());
        }
        let img = Image::from_path(path).map_err(|e| e.to_string())?.to_owned();
        cache.insert(path.to_string(), img.clone());
        Ok(img)
    }
}

/// Commande de l'interface : transmise au service Node, la réponse revient par la file `pending`.
#[tauri::command]
async fn api(ch: String, arg: Option<Value>) -> Result<Value, String> {
    let host = HOST.get().ok_or("Service de sauvegarde indisponible")?.clone();
    let id = host.next.fetch_add(1, Ordering::SeqCst);
    let (tx, rx) = oneshot::channel();
    host.pending.lock().unwrap().insert(id, tx);
    host.write(&json!({"t": "req", "id": id, "ch": ch, "arg": arg}));
    rx.await.map_err(|_| "Le service de sauvegarde ne répond plus".to_string())?
}

fn image_op(a: &Value) -> Result<Value, String> {
    use image::{codecs::jpeg::JpegEncoder, imageops::FilterType, ImageFormat, ImageReader};
    let bytes: Vec<u8> = if let Some(f) = a["file"].as_str() {
        std::fs::read(f).map_err(|e| e.to_string())?
    } else if let Some(b) = a["b64"].as_str() {
        base64::engine::general_purpose::STANDARD.decode(b).map_err(|e| e.to_string())?
    } else {
        return Err("Image absente".into());
    };
    let reader = ImageReader::new(Cursor::new(&bytes)).with_guessed_format().map_err(|e| e.to_string())?;
    if a["info"].as_bool() == Some(true) {
        let (w, h) = reader.into_dimensions().map_err(|e| e.to_string())?;
        return Ok(json!({"width": w, "height": h}));
    }
    let img = reader.decode().map_err(|e| e.to_string())?;
    let (w, h) = (img.width(), img.height());
    let img = match a["width"].as_u64() {
        Some(tw) if (tw as u32) < w && tw > 0 => {
            let th = ((h as u64 * tw) / w as u64).max(1) as u32;
            img.resize_exact(tw as u32, th, FilterType::Lanczos3)
        }
        _ => img,
    };
    let mut out: Vec<u8> = Vec::new();
    if a["format"].as_str() == Some("png") {
        img.write_to(&mut Cursor::new(&mut out), ImageFormat::Png).map_err(|e| e.to_string())?;
    } else {
        let q = a["quality"].as_u64().unwrap_or(85).clamp(1, 100) as u8;
        JpegEncoder::new_with_quality(&mut out, q).encode_image(&img.to_rgb8()).map_err(|e| e.to_string())?;
    }
    Ok(json!({"width": w, "height": h, "b64": base64::engine::general_purpose::STANDARD.encode(out)}))
}

fn create_window(app: &AppHandle, host: &Arc<Host>, a: &Value) -> Result<(), String> {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
        return Ok(());
    }
    let f = |k: &str, d: f64| a[k].as_f64().unwrap_or(d);
    let w = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
        .title("Backin-Time")
        .inner_size(f("width", 1360.0), f("height", 860.0))
        .min_inner_size(f("minWidth", 960.0), f("minHeight", 620.0))
        .decorations(false)
        .fullscreen(a["fullscreen"].as_bool().unwrap_or(true))
        .background_color(tauri::window::Color(0, 0, 0, 255))
        .build()
        .map_err(|e| e.to_string())?;
    let h = host.clone();
    w.on_window_event(move |e| {
        if let WindowEvent::Destroyed = e {
            h.evt("window-closed", Value::Null);
        }
    });
    Ok(())
}

fn create_tray(app: &AppHandle, host: &Arc<Host>, icon: &str) -> Result<(), String> {
    let h = host.clone();
    let h2 = host.clone();
    let tray = TrayIconBuilder::with_id("main")
        .icon(host.icon(icon)?)
        .show_menu_on_left_click(false)
        .on_tray_icon_event(move |_t, e| match e {
            TrayIconEvent::Click { button: MouseButton::Left, button_state: tauri::tray::MouseButtonState::Up, .. } => h.evt("tray-click", Value::Null),
            TrayIconEvent::DoubleClick { button: MouseButton::Left, .. } => h.evt("tray-dblclick", Value::Null),
            _ => {}
        })
        .on_menu_event(move |_a, e| h2.evt("tray-menu", json!(e.id().as_ref())))
        .build(app)
        .map_err(|e| e.to_string())?;
    *host.tray.lock().unwrap() = Some(tray);
    Ok(())
}

fn handle_main(app: &AppHandle, host: &Arc<Host>, method: &str, a: &Value, reply: Reply) {
    let main = app.get_webview_window("main");
    let r: Result<Value, String> = match method {
        "window.create" => create_window(app, host, a).map(|_| Value::Null),
        "window.show" => {
            if let Some(w) = &main {
                let _ = w.unminimize();
                let _ = w.show();
                let _ = w.set_focus();
            }
            Ok(Value::Null)
        }
        "window.minimize" => {
            if let Some(w) = &main {
                let _ = w.minimize();
            }
            Ok(Value::Null)
        }
        "window.close" => {
            if let Some(w) = &main {
                let _ = w.close();
            }
            Ok(Value::Null)
        }
        "tray.create" => create_tray(app, host, a["icon"].as_str().unwrap_or("")).map(|_| Value::Null),
        "tray.setImage" => host.icon(a["icon"].as_str().unwrap_or("")).and_then(|img| {
            if let Some(t) = host.tray.lock().unwrap().as_ref() {
                t.set_icon(Some(img)).map_err(|e| e.to_string())?;
            }
            Ok(Value::Null)
        }),
        "tray.setToolTip" => {
            if let Some(t) = host.tray.lock().unwrap().as_ref() {
                let _ = t.set_tooltip(Some(a["text"].as_str().unwrap_or("")));
            }
            Ok(Value::Null)
        }
        "tray.setMenu" => (|| -> Result<Value, String> {
            let menu = Menu::new(app).map_err(|e| e.to_string())?;
            for it in a["items"].as_array().cloned().unwrap_or_default() {
                if it["separator"].as_bool() == Some(true) {
                    menu.append(&PredefinedMenuItem::separator(app).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
                } else {
                    let id = it["id"].as_str().unwrap_or("0");
                    let label = it["label"].as_str().unwrap_or("");
                    menu.append(&MenuItem::with_id(app, id, label, true, None::<&str>).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
                }
            }
            if let Some(t) = host.tray.lock().unwrap().as_ref() {
                t.set_menu(Some(menu)).map_err(|e| e.to_string())?;
            }
            Ok(Value::Null)
        })(),
        "notify" => app
            .notification()
            .builder()
            .title(a["title"].as_str().unwrap_or("Backin-Time"))
            .body(a["body"].as_str().unwrap_or(""))
            .show()
            .map(|_| Value::Null)
            .map_err(|e| e.to_string()),
        "dialog.open" => {
            let mut d = app.dialog().file();
            if let Some(t) = a["title"].as_str() {
                d = d.set_title(t);
            }
            if let Some(w) = &main {
                d = d.set_parent(w);
            }
            let finish = move |p: Option<tauri_plugin_dialog::FilePath>| {
                let v = match p.and_then(|p| p.into_path().ok()) {
                    Some(p) => json!({"canceled": false, "filePaths": [p.to_string_lossy()]}),
                    None => json!({"canceled": true, "filePaths": []}),
                };
                reply(Ok(v));
            };
            if a["directory"].as_bool() == Some(true) {
                d.pick_folder(finish);
            } else {
                for f in a["filters"].as_array().cloned().unwrap_or_default() {
                    let exts: Vec<String> = f["extensions"].as_array().cloned().unwrap_or_default().iter().filter_map(|e| e.as_str().map(String::from)).collect();
                    let refs: Vec<&str> = exts.iter().map(|s| s.as_str()).collect();
                    d = d.add_filter(f["name"].as_str().unwrap_or("Fichiers"), &refs);
                }
                d.pick_file(finish);
            }
            return;
        }
        "app.quit" => {
            host.quitting.store(true, Ordering::SeqCst);
            host.kill();
            app.exit(0);
            Ok(Value::Null)
        }
        other => Err(format!("Méthode inconnue : {other}")),
    };
    reply(r);
}

fn dispatch(app: &AppHandle, host: &Arc<Host>, m: Value) {
    let id = m["id"].as_u64().unwrap_or(0);
    let method = m["m"].as_str().unwrap_or("").to_string();
    let args = m["a"].clone();
    let h = host.clone();
    let reply: Reply = Box::new(move |r| {
        h.write(&match r {
            Ok(v) => json!({"t": "res", "id": id, "ok": true, "v": v}),
            Err(e) => json!({"t": "res", "id": id, "ok": false, "err": e}),
        })
    });
    if method == "image" {
        std::thread::spawn(move || reply(image_op(&args)));
        return;
    }
    let (app2, host2) = (app.clone(), host.clone());
    let _ = app.run_on_main_thread(move || handle_main(&app2, &host2, &method, &args, reply));
}

fn reader(app: AppHandle, host: Arc<Host>, out: std::process::ChildStdout) {
    for line in BufReader::new(out).lines().map_while(Result::ok) {
        let Ok(m) = serde_json::from_str::<Value>(&line) else { continue };
        match m["t"].as_str() {
            Some("res") => {
                let tx = host.pending.lock().unwrap().remove(&m["id"].as_u64().unwrap_or(0));
                if let Some(tx) = tx {
                    let r = if m["ok"].as_bool() == Some(true) { Ok(m["v"].clone()) } else { Err(m["err"].as_str().unwrap_or("Erreur").to_string()) };
                    let _ = tx.send(r);
                }
            }
            Some("send") => {
                let _ = app.emit("app:event", m["msg"].clone());
            }
            Some("call") => dispatch(&app, &host, m),
            _ => {}
        }
    }
    // Le service s'est arrêté : plus rien à faire ici.
    host.pending.lock().unwrap().clear();
    if !host.quitting.swap(true, Ordering::SeqCst) {
        app.exit(1);
    }
}

fn strip_verbatim(p: PathBuf) -> PathBuf {
    let s = p.to_string_lossy().to_string();
    match s.strip_prefix(r"\\?\") {
        Some(rest) => PathBuf::from(rest),
        None => p,
    }
}

/// Dossier des ressources contenant le service Node (la disposition exacte dépend de la version de Tauri).
fn find_app_dir(app: &AppHandle) -> Option<PathBuf> {
    let res = strip_verbatim(app.path().resource_dir().ok()?);
    let exe_dir = std::env::current_exe().ok().and_then(|e| e.parent().map(|p| p.to_path_buf()));
    let mut roots = vec![res.clone(), res.join("resources")];
    if let Some(e) = exe_dir {
        roots.push(e.clone());
        roots.push(e.join("resources"));
    }
    roots.into_iter().find(|r| r.join("app").join("src").join("sidecar").join("index.js").exists())
}

fn spawn_sidecar(app: &AppHandle, host: &Arc<Host>) -> Result<(), String> {
    let root = find_app_dir(app).ok_or("Ressources de l'application introuvables")?;
    let script = root.join("app").join("src").join("sidecar").join("index.js");
    let node = root.join("node").join(if cfg!(windows) { "node.exe" } else { "node" });
    let node = if node.exists() { node } else { PathBuf::from("node") };
    let p = app.path();
    let s = |r: tauri::Result<PathBuf>| r.ok().map(|p| strip_verbatim(p).to_string_lossy().to_string());
    let paths = json!({
        "home": s(p.home_dir()), "appData": s(p.data_dir()), "documents": s(p.document_dir()), "desktop": s(p.desktop_dir()),
        "pictures": s(p.picture_dir()), "videos": s(p.video_dir()), "music": s(p.audio_dir()), "downloads": s(p.download_dir()),
    });
    let log_dir = p.data_dir().map(|d| d.join("Backin-Time")).ok();
    let stderr = match log_dir.as_ref().and_then(|d| std::fs::create_dir_all(d).ok().map(|_| d.join("service.log"))).and_then(|f| std::fs::File::create(f).ok()) {
        Some(f) => Stdio::from(f),
        None => Stdio::null(),
    };
    let mut cmd = Command::new(&node);
    cmd.arg(&script)
        .args(std::env::args().skip(1))
        .env("BT_PATHS", paths.to_string())
        .env("BT_EXE", std::env::current_exe().map(|e| e.to_string_lossy().to_string()).unwrap_or_default())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(stderr);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let mut child = cmd.spawn().map_err(|e| format!("Impossible de lancer le service ({}) : {e}", node.display()))?;
    *host.stdin.lock().unwrap() = child.stdin.take();
    let out = child.stdout.take().ok_or("stdout indisponible")?;
    *host.child.lock().unwrap() = Some(child);
    let (a, h) = (app.clone(), host.clone());
    std::thread::spawn(move || reader(a, h, out));
    Ok(())
}

fn main() {
    let host = Arc::new(Host {
        stdin: Mutex::new(None),
        child: Mutex::new(None),
        pending: Mutex::new(HashMap::new()),
        next: AtomicU64::new(1),
        tray: Mutex::new(None),
        icons: Mutex::new(HashMap::new()),
        quitting: AtomicBool::new(false),
    });
    let _ = HOST.set(host.clone());
    let h_single = host.clone();
    let h_setup = host.clone();
    let h_run = host.clone();

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(move |_app, _args, _cwd| h_single.evt("second-instance", Value::Null)))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .invoke_handler(tauri::generate_handler![api])
        .setup(move |app| {
            spawn_sidecar(app.handle(), &h_setup).map_err(|e| -> Box<dyn std::error::Error> { e.into() })
        })
        .build(tauri::generate_context!())
        .expect("démarrage de Backin-Time impossible");

    app.run(move |_app, event| match event {
        // Sans fenêtre, l'application continue de sauvegarder dans la zone de notification.
        RunEvent::ExitRequested { api, code, .. } => {
            if code.is_none() && !h_run.quitting.load(Ordering::SeqCst) {
                api.prevent_exit();
            }
        }
        RunEvent::Exit => h_run.kill(),
        _ => {}
    });
}
