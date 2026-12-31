#![windows_subsystem = "windows"]
//! DawReel: windows, recording and files. The page in ../src does the editing and the export.
mod capture;
mod share;

use capture::{os, Cmd, Engine, Kind, Region};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::{mpsc::channel, Arc, Mutex};
use std::time::Duration;
use tauri::{ipc::Response, AppHandle, LogicalSize, Manager, Monitor, PhysicalPosition, PhysicalSize, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

type Res<T> = Result<T, String>;
fn text(e: impl std::fmt::Display) -> String { e.to_string() }

const PANEL: (f64, f64) = (400.0, 760.0);
const EDITOR: (f64, f64) = (1060.0, 840.0);
const EDGE: f64 = 6.0; // frame line thickness, always drawn outside the recorded area
const BAR: f64 = 38.0; // controls under the frame
const BAR_WIDTH: f64 = 356.0; // they need this much room, also when the frame is narrower

/// The recorded area in physical pixels, always 9:16.
#[derive(Clone, Copy, Default)]
struct Frame { x: i32, y: i32, w: i32, h: i32 }

#[derive(Default)]
struct Ui {
    frame: Frame, display: usize, recording: bool, paused: bool, takes: u64,
    drag: Option<(bool, PhysicalPosition<f64>, Frame)>,
    corner: (i32, i32),  // of the frame's window
    hot: Vec<[f64; 4]>,  // buttons in that window: left, top, right, bottom
}

struct App {
    ui: Mutex<Ui>,
    region: Arc<Mutex<Region>>,
    engine: Mutex<Option<Engine>>,
    jobs: Mutex<std::collections::HashMap<String, u64>>,
    data: PathBuf,
    videos: PathBuf,
    export_dir: Mutex<Option<PathBuf>>,
    share: Mutex<Option<share::Share>>,
    test: Option<String>,
}

/* ---------- frame ---------- */

fn screens(app: &AppHandle) -> Vec<Monitor> { app.available_monitors().unwrap_or_default() }
fn screen(app: &AppHandle, i: usize) -> Res<Monitor> {
    let mut all = screens(app);
    if all.is_empty() { return Err("No display found.".into()); }
    let i = if i < all.len() { i } else { 0 };
    Ok(all.swap_remove(i))
}

fn clamp(f: Frame, m: &Monitor) -> Frame {
    let (p, s) = (m.position(), m.size());
    let (sw, sh) = (s.width as i32, s.height as i32);
    let h = f.h.min(sh).min(sw * 16 / 9).max((240.0 * m.scale_factor()) as i32);
    let w = (h as f64 * 9.0 / 16.0).round() as i32;
    Frame { x: f.x.min(p.x + sw - w).max(p.x), y: f.y.min(p.y + sh - h).max(p.y), w, h }
}

fn fractions(app: &AppHandle, st: &App) -> Res<Value> {
    let ui = st.ui.lock().unwrap();
    let m = screen(app, ui.display)?;
    let (p, s, f) = (m.position(), m.size(), ui.frame);
    let r = Region { x: (f.x - p.x) as f64 / s.width as f64, y: (f.y - p.y) as f64 / s.height as f64, w: f.w as f64 / s.width as f64, h: f.h as f64 / s.height as f64 };
    *st.region.lock().unwrap() = r;
    Ok(json!({ "x": r.x, "y": r.y, "w": r.w, "h": r.h, "displayId": ui.display }))
}

fn emit(app: &AppHandle, window: &str, name: &str, v: Value) {
    if let Some(w) = app.get_webview_window(window) { let _ = w.eval(format!("window.__dawEmit?.('{name}', {v})")); }
}

fn place(app: &AppHandle) {
    let st = app.state::<App>();
    let layout = {
        let mut ui = st.ui.lock().unwrap();
        let Ok(m) = screen(app, ui.display) else { return };
        let (k, f, p) = (m.scale_factor(), ui.frame, *m.position());
        let (e, b) = ((EDGE * k) as i32, (BAR * k) as i32);
        let (right, bottom) = (p.x + m.size().width as i32, p.y + m.size().height as i32);
        // The controls go under the frame, else above it, else over its lower edge.
        let side = if f.y + f.h + e + b <= bottom { "below" } else if f.y - e - b >= p.y { "above" } else { "inside" };
        let width = (f.w + e * 2).max((BAR_WIDTH * k) as i32);
        let x = (f.x - e - (width - f.w - e * 2) / 2).min(right + e - width).max(p.x - e);
        let y = f.y - e - if side == "above" { b } else { 0 };
        ui.corner = (x, y);
        if let Some(w) = app.get_webview_window("overlay") {
            let _ = w.set_position(PhysicalPosition::new(x, y));
            let _ = w.set_size(PhysicalSize::new(width as u32, (f.h + e * 2 + if side == "inside" { 0 } else { b }) as u32));
        }
        json!({ "side": side, "left": (f.x - e - x) as f64 / k, "width": (f.w + e * 2) as f64 / k })
    };
    emit(app, "overlay", "overlay-layout", layout);
    if let Ok(r) = fractions(app, &st) { emit(app, "main", "region", r); }
}

fn save_settings(st: &App) {
    let ui = st.ui.lock().unwrap();
    let f = ui.frame;
    let _ = std::fs::create_dir_all(&st.data);
    let _ = std::fs::write(st.data.join("frame.json"), json!({ "frame": [f.x, f.y, f.h], "display": ui.display }).to_string());
}

fn load_settings(app: &AppHandle, st: &App) -> Res<()> {
    let v: Value = std::fs::read(st.data.join("frame.json")).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or(Value::Null);
    let mut ui = st.ui.lock().unwrap();
    let first = app.primary_monitor().ok().flatten().and_then(|p| screens(app).iter().position(|m| m.position() == p.position())).unwrap_or(0);
    ui.display = v["display"].as_u64().map_or(first, |d| d as usize).min(screens(app).len().max(1) - 1);
    let m = screen(app, ui.display)?;
    let (p, s) = (m.position(), m.size());
    let n = |i: usize, d: i32| v["frame"][i].as_i64().map_or(d, |x| x as i32);
    ui.frame = clamp(Frame { x: n(0, p.x + s.width as i32 / 5), y: n(1, p.y + s.height as i32 / 10), w: 0, h: n(2, s.height as i32 * 3 / 4) }, &m);
    Ok(())
}

/// The frame lets clicks through except over its controls, and follows the mouse while a handle is held.
fn follow_mouse(app: AppHandle) {
    let mut hot = false;
    loop {
        std::thread::sleep(Duration::from_millis(16));
        let Some(w) = app.get_webview_window("overlay") else { return };
        let Ok(c) = app.cursor_position() else { continue };
        let st = app.state::<App>();
        let mut moved = false;
        let over = {
            let mut ui = st.ui.lock().unwrap();
            let Ok(m) = screen(&app, ui.display) else { continue };
            if let Some((resize, from, f)) = ui.drag {
                let (dx, dy) = ((c.x - from.x) as i32, (c.y - from.y) as i32);
                let to = if resize { Frame { h: f.h + dy.max(dx * 16 / 9), ..f } } else { Frame { x: f.x + dx, y: f.y + dy, ..f } };
                ui.frame = clamp(to, &m);
                moved = true;
            }
            let k = m.scale_factor();
            let (x, y) = ((c.x - ui.corner.0 as f64) / k, (c.y - ui.corner.1 as f64) / k);
            ui.drag.is_some() || ui.hot.iter().any(|h| x >= h[0] && x < h[2] && y >= h[1] && y < h[3])
        };
        if moved { place(&app); }
        if over != hot { hot = over; let _ = w.set_ignore_cursor_events(!hot); }
    }
}

/* ---------- reels on disk ---------- */

fn reel(st: &App, id: &str) -> Res<PathBuf> {
    if id.is_empty() || !id.bytes().all(|b| b.is_ascii_digit() || b == b'-') { return Err("Bad reel id".into()); }
    Ok(st.data.join("reels").join(id))
}
fn stamp() -> String {
    let [y, mo, d, h, mi, s] = os::clock();
    format!("{y:04}{mo:02}{d:02}-{h:02}{mi:02}{s:02}")
}
/// A finished video: a reel's export by its id, or a whole-screen recording by its file name.
fn finished(st: &App, id: &str) -> Res<PathBuf> {
    if id.starts_with("screen-") && id.ends_with(".mp4") && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'.') { return Ok(st.videos.join(id)); }
    project(st, id)?["output"].as_str().map(PathBuf::from).filter(|f| f.exists()).ok_or_else(|| "Export the reel first.".into())
}
fn new_reel(st: &App) -> Res<String> {
    let base = stamp();
    std::fs::create_dir_all(st.data.join("reels")).map_err(text)?;
    for n in 0..1000 {
        let id = if n == 0 { base.clone() } else { format!("{base}-{n}") };
        if std::fs::create_dir(reel(st, &id)?).is_ok() { return Ok(id); }
    }
    Err("Could not make a folder for the recording.".into())
}
fn project(st: &App, id: &str) -> Res<Value> {
    serde_json::from_slice(&std::fs::read(reel(st, id)?.join("project.json")).map_err(text)?).map_err(text)
}
fn write_project(st: &App, id: &str, p: &Value) -> Res<()> {
    let file = reel(st, id)?.join("project.json");
    let tmp = file.with_extension("tmp");
    std::fs::write(&tmp, p.to_string()).map_err(text)?;
    std::fs::rename(tmp, file).map_err(text)
}

#[tauri::command(async)]
fn read_reel(st: State<App>, id: String, file: String) -> Res<Response> {
    if !["clip.mp4", "sound.wav", "voice.wav"].contains(&file.as_str()) { return Err("Bad file".into()); }
    Ok(Response::new(std::fs::read(reel(&st, &id)?.join(file)).map_err(text)?))
}

#[tauri::command(async)]
fn save_file(st: State<App>, request: tauri::ipc::Request) -> Res<String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else { return Err("Expected bytes".into()) };
    let head = |k: &str| request.headers().get(k).and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
    let (name, id) = (head("name"), head("id"));
    let folder = reel(&st, &id)?;
    let ext = match name.as_str() { "clip.mp4" | "sound.wav" | "voice.wav" => { std::fs::write(folder.join(name), bytes).map_err(text)?; return Ok(id); } "reel" => "mp4", "cover" => "png", _ => return Err("Bad file".into()) };
    let target_dir = st.export_dir.lock().unwrap().clone().unwrap_or_else(|| st.videos.clone());
    std::fs::create_dir_all(&target_dir).map_err(text)?;
    let mut file = target_dir.join(format!("{name}-{id}.{ext}"));
    let mut n = 2;
    while file.exists() { file = target_dir.join(format!("{name}-{id}-v{n}.{ext}")); n += 1; }
    std::fs::write(&file, bytes).map_err(text)?;
    if name == "reel" { let mut p = project(&st, &id)?; p["output"] = json!(file); write_project(&st, &id, &p)?; }
    Ok(file.display().to_string())
}

/// Sound level, microphone level and picture size, 4 bytes each. The picture follows only when it has changed.
#[tauri::command(async)]
fn live(app: AppHandle, st: State<App>) -> Res<Response> {
    let seen = !panel(&app)?.is_minimized().unwrap_or(false);
    let engine = st.engine.lock().unwrap();
    let Some(e) = engine.as_ref() else { return Ok(Response::new(vec![])) };
    let mut l = e.live.lock().unwrap();
    if let Some(why) = &l.ended { return Err(why.clone()); }
    l.wanted = seen;
    let mut out = vec![];
    for v in [l.peak, l.mic] { out.extend((20.0 * (v + 1e-6).log10()).to_le_bytes()); }
    for v in [l.size.0, l.size.1] { out.extend(v.to_le_bytes()); }
    out.append(&mut l.pixels);
    Ok(Response::new(out))
}

/* ---------- everything else the page asks for ---------- */

/// Sends the recorder a request and waits for its answer.
fn ask<T>(st: &App, make: impl FnOnce(std::sync::mpsc::Sender<Res<T>>) -> Cmd) -> Res<T> {
    let (reply, answer) = channel();
    st.engine.lock().unwrap().as_ref().ok_or("The capture is not running.")?.tx.send(make(reply)).map_err(text)?;
    answer.recv().map_err(|_| "The capture stopped.".to_string())?
}

fn panel(app: &AppHandle) -> Res<WebviewWindow> { app.get_webview_window("main").ok_or_else(|| "No window".into()) }

/// Where to start looking for a folder: the usual ones, then the drives.
fn places(app: &AppHandle, st: &App) -> Value {
    let p = app.path();
    let usual = [("DawReel", Ok(st.videos.clone())), ("Videos", p.video_dir()), ("Desktop", p.desktop_dir()), ("Documents", p.document_dir()), ("Downloads", p.download_dir())];
    #[allow(unused_mut)]
    let mut list: Vec<Value> = usual.into_iter().filter_map(|(name, dir)| dir.ok().filter(|d| d.is_dir()).map(|d| json!({ "name": name, "path": d.display().to_string() }))).collect();
    #[cfg(windows)]
    list.extend(os::drives().into_iter().map(|d| json!({ "name": format!("Drive {}", &d[..2]), "path": d, "drive": true })));
    json!(list)
}

fn hidden(e: &std::fs::DirEntry) -> bool {
    #[cfg(windows)]
    { use std::os::windows::fs::MetadataExt; e.metadata().map_or(true, |m| m.file_attributes() & 0x6 != 0) } // hidden or system
    #[cfg(not(windows))]
    { e.file_name().to_string_lossy().starts_with('.') }
}

/// The folders in a folder, or in the nearest one above it that exists.
fn folders(path: &str) -> Res<Value> {
    let mut dir = PathBuf::from(path);
    while !dir.is_dir() { if !dir.pop() { return Err("This folder or drive is not available.".into()); } }
    let entries = std::fs::read_dir(&dir).map_err(|e| if e.kind() == std::io::ErrorKind::PermissionDenied { "You are not allowed to open this folder.".into() } else { text(e) })?;
    let mut found: Vec<(String, String)> = entries.flatten().filter(|e| !hidden(e) && e.path().is_dir()).map(|e| (e.file_name().to_string_lossy().into_owned(), e.path().display().to_string())).collect();
    found.sort_by_key(|(name, _)| name.to_lowercase());
    let list: Vec<Value> = found.into_iter().map(|(name, path)| json!({ "name": name, "path": path })).collect();
    Ok(json!({ "path": dir.display().to_string(), "parent": dir.parent().map(|p| p.display().to_string()), "folders": list }))
}

#[tauri::command(async)]
fn daw(app: AppHandle, st: State<App>, name: String, args: Vec<Value>) -> Res<Value> {
    let arg = args.first().cloned().unwrap_or(Value::Null);
    let id = arg.as_str().unwrap_or("").to_string();
    let ok = Ok(Value::Null);
    match name.as_str() {
        "cap-open" => {
            let mut engine = st.engine.lock().unwrap();
            *engine = None;
            fractions(&app, &st)?;
            let i = st.ui.lock().unwrap().display;
            let m = screen(&app, i)?;
            let e = Engine::open((m.position().x, m.position().y), m.scale_factor(), st.region.clone(), arg["mic"].as_str().map(str::to_string), arg["full"] == json!(true))?;
            let info = e.live.lock().unwrap().info.clone();
            *engine = Some(e);
            Ok(json!(info))
        }
        "cap-close" => { *st.engine.lock().unwrap() = None; ok }
        "microphones" => Ok(os::microphones().into_iter().map(|(id, name)| json!({ "id": id, "name": name })).collect()),
        "rec-start" => {
            let kind = match id.as_str() { "wide" => Kind::Wide, "full" => Kind::Full, _ => Kind::Slice };
            let (id, place) = if kind == Kind::Full { let f = format!("screen-{}.mp4", stamp()); (f.clone(), st.videos.join(f)) } else { let id = new_reel(&st)?; let r = reel(&st, &id)?; (id, r) };
            let n = { let mut ui = st.ui.lock().unwrap(); ui.takes += 1; ui.takes };
            if let Err(e) = ask(&st, |reply| Cmd::Start { id: n, place: place.clone(), kind, reply }) { if kind != Kind::Full { let _ = std::fs::remove_dir_all(place); } return Err(e); }
            st.jobs.lock().unwrap().insert(id.clone(), n);
            Ok(json!(id))
        }
        "rec-pause" | "rec-resume" => {
            let n = *st.jobs.lock().unwrap().get(&id).ok_or("No such recording")?;
            if name == "rec-pause" { return Ok(json!(ask(&st, |reply| Cmd::Pause { id: n, reply })?)); }
            fractions(&app, &st)?;
            ask(&st, |reply| Cmd::Resume { id: n, reply })?;
            ok
        }
        "rec-stop" => {
            let n = st.jobs.lock().unwrap().remove(&id).ok_or("No such recording")?;
            Ok(json!(ask(&st, |reply| Cmd::Stop { id: n, reply })?))
        }
        "rec-cancel" => {
            if let (Some(n), Some(e)) = (st.jobs.lock().unwrap().remove(&id), st.engine.lock().unwrap().as_ref()) { let _ = e.tx.send(Cmd::Cancel(n)); }
            ok
        }
        "reel-new" => Ok(json!(new_reel(&st)?)),
        "reel-finish" => { write_project(&st, &id, args.get(1).unwrap_or(&Value::Null))?; ok }
        "reel-project" => project(&st, &id),
        "reel-list" => {
            let mut ids: Vec<String> = std::fs::read_dir(st.data.join("reels")).map(|d| d.flatten().filter_map(|e| e.file_name().into_string().ok()).collect()).unwrap_or_default();
            ids.sort_by(|a, b| b.cmp(a));
            Ok(ids.iter().filter_map(|id| {
                let p = project(&st, id).ok()?;
                let output = p["output"].as_str().filter(|f| std::path::Path::new(f).exists());
                Some(json!({ "id": id, "created": p["created"], "duration": p["duration"], "thumb": p["thumb"], "output": output }))
            }).collect())
        }
        "reel-save-edit" => { let mut p = project(&st, &id)?; p["edit"] = args.get(1).cloned().unwrap_or(Value::Null); write_project(&st, &id, &p)?; ok }
        "reel-show" => {
            os::show(&finished(&st, &id)?).map_err(text)?;
            ok
        }
        "share-start" => {
            let file = finished(&st, &id)?;
            let mut places = os::addresses();
            if st.test.is_some() || flag("--loopback").is_some() { places = vec![("This computer".into(), std::net::Ipv4Addr::LOCALHOST)]; }
            let want = args.get(1).and_then(Value::as_str).unwrap_or("");
            let (_, ip) = places.iter().find(|p| p.1.to_string() == want).or(places.first()).ok_or("This computer is not connected to Wi-Fi or a network cable.")?;
            *st.share.lock().unwrap() = None;
            let s = share::start(file, *ip)?;
            let qr = qrcodegen::QrCode::encode_text(&s.url, qrcodegen::QrCodeEcc::Medium).map_err(text)?;
            let rows: Vec<String> = (0..qr.size()).map(|y| (0..qr.size()).map(|x| if qr.get_module(x, y) { '1' } else { '0' }).collect()).collect();
            let out = json!({ "url": s.url, "qr": rows, "ip": ip.to_string(), "networks": places.iter().map(|(n, i)| json!({ "name": n, "ip": i.to_string() })).collect::<Vec<_>>() });
            *st.share.lock().unwrap() = Some(s);
            Ok(out)
        }
        "share-state" => Ok(json!(st.share.lock().unwrap().as_ref().map_or(3, |s| s.state.load(std::sync::atomic::Ordering::Relaxed)))),
        "share-stop" => { *st.share.lock().unwrap() = None; ok }
        "app-version" => Ok(json!(app.package_info().version.to_string())),
        "default-export-dir" => Ok(json!(st.videos.display().to_string())),
        "folder-places" => Ok(places(&app, &st)),
        "folder-list" => folders(&id),
        "folder-new" => {
            let name = args.get(1).and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
            if name.is_empty() || name.ends_with('.') || name.contains(|c: char| c.is_control() || r#"\/:*?"<>|"#.contains(c)) { return Err("A folder cannot have that name.".into()); }
            let dir = PathBuf::from(&id).join(name);
            std::fs::create_dir(&dir).map_err(|e| match e.kind() {
                std::io::ErrorKind::AlreadyExists => "There is already something with that name here.".to_string(),
                std::io::ErrorKind::PermissionDenied => "You are not allowed to make a folder here.".to_string(),
                _ => text(e),
            })?;
            Ok(json!(dir.display().to_string()))
        }
        #[cfg(target_os = "macos")] // everywhere else the page has its own
        "pick-folder" => {
            let init = arg.as_str().map(str::to_string);
            Ok(json!(os::pick_folder(init.as_deref())))
        }
        "set-export-dir" => {
            let dir = arg.as_str().filter(|s| !s.trim().is_empty()).map(PathBuf::from);
            *st.export_dir.lock().unwrap() = dir;
            ok
        }
        "update-open" => {
            let page = "https://github.com/ParshvLimbad/dawreel/releases/latest";
            std::process::Command::new(if cfg!(target_os = "macos") { "/usr/bin/open" } else { "explorer" }).arg(page).spawn().map_err(text)?;
            ok
        }
        "reel-trash" => { trash::delete(reel(&st, &id)?).map_err(text)?; Ok(json!(true)) }
        "region-get" => fractions(&app, &st),
        "displays" => {
            let current = st.ui.lock().unwrap().display;
            Ok(screens(&app).iter().enumerate().map(|(i, m)| json!({ "id": i, "label": format!("{}: {}×{}", i + 1, m.size().width, m.size().height), "current": i == current })).collect())
        }
        "display-set" => {
            {
                let mut ui = st.ui.lock().unwrap();
                let (from, i) = (screen(&app, ui.display)?, arg.as_u64().unwrap_or(0) as usize);
                let to = screen(&app, i)?;
                let f = ui.frame;
                ui.display = i;
                ui.frame = clamp(Frame { x: to.position().x + f.x - from.position().x, y: to.position().y + f.y - from.position().y, ..f }, &to);
            }
            save_settings(&st);
            place(&app);
            ok
        }
        "overlay-show" => {
            if let Some(w) = app.get_webview_window("overlay") { if arg == json!(true) { w.show() } else { w.hide() }.map_err(text)?; }
            ok
        }
        "recording" => {
            { let mut ui = st.ui.lock().unwrap(); ui.recording = arg["on"] == json!(true); ui.paused = arg["paused"] == json!(true); }
            emit(&app, "overlay", "recording", arg);
            ok
        }
        "editor-mode" => {
            let (w, on) = (panel(&app)?, arg == json!(true));
            let m = w.current_monitor().map_err(text)?.ok_or("No display")?;
            let (k, area, want) = (m.scale_factor(), m.work_area(), if on { EDITOR } else { PANEL });
            let (ww, wh) = (((want.0 * k) as i32).min(area.size.width as i32), ((want.1 * k) as i32).min(area.size.height as i32));
            let (x, y) = if on {
                (
                    area.position.x + ((area.size.width as i32 - ww) / 2).max(0),
                    area.position.y + ((area.size.height as i32 - wh) / 2).max(0),
                )
            } else {
                let (p, s) = (w.outer_position().map_err(text)?, w.outer_size().map_err(text)?);
                (
                    (p.x + s.width as i32 - ww).min(area.position.x + area.size.width as i32 - ww).max(area.position.x),
                    p.y.min(area.position.y + area.size.height as i32 - wh).max(area.position.y),
                )
            };
            if !on && w.is_maximized().unwrap_or(false) { let _ = w.unmaximize(); }
            w.set_resizable(on).map_err(text)?;
            let min = if on { Some(LogicalSize::new(900.0, 680.0)) } else { None };
            w.set_min_size(min).map_err(text)?;
            w.set_size(PhysicalSize::new(ww as u32, wh as u32)).map_err(text)?;
            w.set_position(PhysicalPosition::new(x, y)).map_err(text)?;
            w.set_always_on_top(!on).map_err(text)?;
            if on { let _ = w.show(); let _ = w.set_focus(); }
            ok
        }
        "win-min" => { panel(&app)?.minimize().map_err(text)?; ok }
        "win-max" => {
            let w = panel(&app)?;
            if !w.is_resizable().unwrap_or(false) { return Ok(json!(false)); }
            let is_max = w.is_maximized().unwrap_or(false);
            if is_max { w.unmaximize().map_err(text)?; } else { w.maximize().map_err(text)?; }
            Ok(json!(!is_max))
        }
        "win-is-max" => Ok(json!(panel(&app)?.is_maximized().unwrap_or(false))),
        "win-protect" => { panel(&app)?.set_content_protected(arg.as_bool().unwrap_or(true)).map_err(text)?; ok }
        "win-top" => { panel(&app)?.set_always_on_top(arg.as_bool().unwrap_or(true)).map_err(text)?; ok }
        "win-drag" => { panel(&app)?.start_dragging().map_err(text)?; ok }
        "win-close" => { app.exit(0); ok }
        "overlay-hot" => { st.ui.lock().unwrap().hot = serde_json::from_value(arg).map_err(text)?; ok }
        "overlay-press" => { emit(&app, "main", "press", arg); ok }
        "overlay-drag" => {
            let at = app.cursor_position().map_err(text)?;
            let mut ui = st.ui.lock().unwrap();
            let was = ui.drag.is_some();
            ui.drag = match id.as_str() { _ if ui.recording && !(ui.paused && id == "move") => None, "move" => Some((false, at, ui.frame)), "size" => Some((true, at, ui.frame)), _ => None };
            let done = was && ui.drag.is_none();
            drop(ui);
            if done { save_settings(&st); }
            ok
        }
        "selftest-done" => {
            let _ = std::fs::write(st.data.join("selftest.json"), serde_json::to_string_pretty(&arg).unwrap_or_default());
            app.exit(if arg["ok"] == json!(true) { 0 } else { 1 });
            ok
        }
        _ => Err("Unknown call".into()),
    }
}

/// The page's sound as AAC, on systems whose web engine cannot encode it.
#[tauri::command(async)]
fn aac(request: tauri::ipc::Request) -> Res<Response> {
    #[cfg(target_os = "macos")]
    if let tauri::ipc::InvokeBody::Raw(bytes) = request.body() {
        let rate = request.headers().get("rate").and_then(|v| v.to_str().ok()).and_then(|v| v.parse().ok()).unwrap_or(48000);
        let x: Vec<f32> = bytes.chunks_exact(4).map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])).collect();
        let bits = request.headers().get("bits").and_then(|v| v.to_str().ok()).and_then(|v| v.parse().ok()).unwrap_or(192000);
        return Ok(Response::new(os::aac(&x, rate, bits)?));
    }
    let _ = request;
    Err("Not needed here".into())
}

fn flag(name: &str) -> Option<String> { std::env::args().find(|a| a.starts_with(name)) }

fn main() {
    let test = flag("--selftest").map(|a| a[2..].to_string());
    let visible = flag("--visible").is_some();
    let mut builder = tauri::Builder::default();
    if test.is_none() {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _, _| { if let Ok(w) = panel(app) { let _ = w.unminimize(); let _ = w.set_focus(); } }));
    }
    builder
        .plugin(tauri_plugin_global_shortcut::Builder::new().with_handler(|app, key, e| {
            if e.state() == ShortcutState::Pressed { 
                use tauri_plugin_global_shortcut::Code;
                emit(app, "main", "press", json!(match key.key { Code::F8 => "pause", Code::F9 => "record", _ => "replay" }));
            }
        }).build())
        .invoke_handler(tauri::generate_handler![aac, daw, live, read_reel, save_file])
        .setup(move |app| {
            let h = app.handle().clone();
            let (data, videos) = match flag("--data=") { // tests keep their files away from the user's
                Some(d) => (PathBuf::from(&d[7..]), PathBuf::from(&d[7..]).join("videos")),
                // The same folder version 1 used, so older recordings show up.
                None => (app.path().data_dir()?.join("DawReel"), app.path().video_dir()?.join("DawReel")),
            };
            let own = flag("--data=").map(|_| data.join("web")); // and their settings too
            app.manage(App { ui: Default::default(), region: Default::default(), engine: Default::default(), jobs: Default::default(), export_dir: Default::default(), share: Default::default(), data, videos, test: test.clone() });
            let st = app.state::<App>();
            load_settings(&h, &st)?;

            let page = |name: &str, url: &str| {
                let w = WebviewWindowBuilder::new(app, name, WebviewUrl::App(url.into()));
                if let Some(d) = &own { w.data_directory(d.clone()) } else { w }
                .initialization_script(format!("window.__MAC = {};\n{}", cfg!(target_os = "macos"), include_str!("../bridge.js")))
                    .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled).accept_first_mouse(true).visible_on_all_workspaces(cfg!(target_os = "macos"))
                .decorations(false).resizable(false).always_on_top(true).content_protected(!visible).enable_clipboard_access() // for Paste in the text menu
                .additional_browser_args("--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --autoplay-policy=no-user-gesture-required --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows")
            };
            let url = st.test.as_ref().map_or("index.html".into(), |t| format!("index.html?{t}"));
            let main = page("main", &url).title("DawReel").inner_size(PANEL.0, PANEL.1).visible(false).background_color(tauri::window::Color(0, 0, 0, 255)).build()?;
            if let Some(m) = main.primary_monitor()? {
                let (a, k) = (m.work_area(), m.scale_factor());
                let size = LogicalSize::new(PANEL.0, PANEL.1).to_physical::<i32>(k);
                main.set_size(PhysicalSize::new(size.width as u32, size.height as u32))?;
                main.set_position(PhysicalPosition::new(a.position.x + a.size.width as i32 - size.width - (24.0 * k) as i32, a.position.y + ((a.size.height as i32 - size.height) / 2).max(0)))?;
            }
            main.show()?;
            main.set_focus()?;
            main.on_window_event({ let h = h.clone(); move |e| if let tauri::WindowEvent::Destroyed = e { h.exit(0) } });
            if st.test.is_some() { return Ok(()); }

            let overlay = page("overlay", "overlay.html").title("DawReel frame").transparent(true).shadow(false).skip_taskbar(true).focusable(false).focused(false).visible(false).build()?;
            overlay.set_ignore_cursor_events(true)?;
            place(&h);
            overlay.show()?;
            let keys = app.global_shortcut();
            for k in ["ctrl+shift+f8", "ctrl+shift+f9", "ctrl+shift+f10"] { if let Err(e) = keys.register(k) { eprintln!("{k}: {e}"); } }
            std::thread::spawn({ let h = h.clone(); move || { std::thread::sleep(Duration::from_millis(800)); place(&h); follow_mouse(h) } });
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("DawReel could not start");
}
