#![windows_subsystem = "windows"]
//! DawReel: windows, recording and files. The page in ../src does the editing and the export.
mod capture;

use capture::{Cmd, Engine, Region};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::{mpsc::channel, Arc, Mutex};
use std::time::Duration;
use tauri::{ipc::Response, AppHandle, LogicalSize, Manager, Monitor, PhysicalPosition, PhysicalSize, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
use windows::Win32::Foundation::POINT;
use windows::Win32::Graphics::Gdi::{MonitorFromPoint, MONITOR_DEFAULTTONEAREST};
use windows::Win32::System::SystemInformation::GetLocalTime;

type Res<T> = Result<T, String>;
fn text(e: impl std::fmt::Display) -> String { e.to_string() }

const PANEL: (f64, f64) = (400.0, 760.0);
const EDITOR: (f64, f64) = (1060.0, 840.0);
const EDGE: f64 = 6.0; // frame line thickness, always drawn outside the recorded area
const BAR: f64 = 34.0; // handle strip under the frame

/// The recorded area in physical pixels, always 9:16.
#[derive(Clone, Copy, Default)]
struct Frame { x: i32, y: i32, w: i32, h: i32 }

#[derive(Default)]
struct Ui { frame: Frame, display: usize, recording: bool, below: bool, drag: Option<(bool, PhysicalPosition<f64>, Frame)>, takes: u64 }

struct App {
    ui: Mutex<Ui>,
    region: Arc<Mutex<Region>>,
    engine: Mutex<Option<Engine>>,
    jobs: Mutex<std::collections::HashMap<String, u64>>,
    data: PathBuf,
    videos: PathBuf,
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
    let below = {
        let mut ui = st.ui.lock().unwrap();
        let Ok(m) = screen(app, ui.display) else { return };
        let (e, b, f) = ((EDGE * m.scale_factor()) as i32, (BAR * m.scale_factor()) as i32, ui.frame);
        ui.below = f.y + f.h + e + b <= m.position().y + m.size().height as i32;
        if let Some(w) = app.get_webview_window("overlay") {
            let _ = w.set_position(PhysicalPosition::new(f.x - e, f.y - e - if ui.below { 0 } else { b }));
            let _ = w.set_size(PhysicalSize::new((f.w + e * 2) as u32, (f.h + e * 2 + b) as u32));
        }
        ui.below
    };
    emit(app, "overlay", "overlay-layout", json!({ "below": below }));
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

/// The frame lets clicks through except over its two handles, and follows the mouse while one is held.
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
            let (k, f) = (m.scale_factor(), ui.frame);
            let top = if ui.below { f.y as f64 + f.h as f64 + EDGE * k } else { f.y as f64 - (EDGE + BAR) * k };
            let (l, r) = (f.x as f64, (f.x + f.w) as f64);
            ui.drag.is_some() || (c.y >= top && c.y < top + BAR * k && ((c.x >= l && c.x < l + 100.0 * k) || (c.x > r - 66.0 * k && c.x <= r)))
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
fn new_reel(st: &App) -> Res<String> {
    let t = unsafe { GetLocalTime() };
    let base = format!("{:04}{:02}{:02}-{:02}{:02}{:02}", t.wYear, t.wMonth, t.wDay, t.wHour, t.wMinute, t.wSecond);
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
    if !["clip.mp4", "sound.wav"].contains(&file.as_str()) { return Err("Bad file".into()); }
    Ok(Response::new(std::fs::read(reel(&st, &id)?.join(file)).map_err(text)?))
}

#[tauri::command(async)]
fn save_file(st: State<App>, request: tauri::ipc::Request) -> Res<String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else { return Err("Expected bytes".into()) };
    let head = |k: &str| request.headers().get(k).and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
    let (name, id) = (head("name"), head("id"));
    let folder = reel(&st, &id)?;
    let ext = match name.as_str() { "clip.mp4" => { std::fs::write(folder.join(name), bytes).map_err(text)?; return Ok(id); } "reel" => "mp4", "cover" => "png", _ => return Err("Bad file".into()) };
    std::fs::create_dir_all(&st.videos).map_err(text)?;
    let mut file = st.videos.join(format!("{name}-{id}.{ext}"));
    let mut n = 2;
    while file.exists() { file = st.videos.join(format!("{name}-{id}-v{n}.{ext}")); n += 1; }
    std::fs::write(&file, bytes).map_err(text)?;
    if name == "reel" { let mut p = project(&st, &id)?; p["output"] = json!(file); write_project(&st, &id, &p)?; }
    Ok(file.display().to_string())
}

/// 4 bytes of sound level, then the frame area as RGBA.
#[tauri::command(async)]
fn live(st: State<App>) -> Res<Response> {
    let engine = st.engine.lock().unwrap();
    let Some(e) = engine.as_ref() else { return Ok(Response::new(vec![])) };
    let mut l = e.live.lock().unwrap();
    if let Some(why) = &l.ended { return Err(why.clone()); }
    l.wanted = true;
    if l.pixels.is_empty() { return Ok(Response::new(vec![])); }
    let mut out = (20.0 * (l.peak + 1e-6).log10()).to_le_bytes().to_vec();
    out.extend_from_slice(&l.pixels);
    Ok(Response::new(out))
}

/* ---------- everything else the page asks for ---------- */

fn panel(app: &AppHandle) -> Res<WebviewWindow> { app.get_webview_window("main").ok_or_else(|| "No window".into()) }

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
            let p = *screen(&app, i)?.position();
            let monitor = unsafe { MonitorFromPoint(POINT { x: p.x + 1, y: p.y + 1 }, MONITOR_DEFAULTTONEAREST) };
            let e = Engine::open(monitor.0 as isize, st.region.clone())?;
            let info = e.live.lock().unwrap().info.clone();
            *engine = Some(e);
            Ok(json!(info))
        }
        "cap-close" => { *st.engine.lock().unwrap() = None; ok }
        "rec-start" => {
            let id = new_reel(&st)?;
            let n = { let mut ui = st.ui.lock().unwrap(); ui.takes += 1; ui.takes };
            let (reply, answer) = channel();
            {
                let engine = st.engine.lock().unwrap();
                let e = engine.as_ref().ok_or("The capture is not running.")?;
                e.tx.send(Cmd::Start { id: n, dir: reel(&st, &id)?, wide: arg.as_bool().unwrap_or(false), reply }).map_err(text)?;
            }
            if let Err(e) = answer.recv().map_err(text)? { let _ = std::fs::remove_dir_all(reel(&st, &id)?); return Err(e); }
            st.jobs.lock().unwrap().insert(id.clone(), n);
            Ok(json!(id))
        }
        "rec-stop" => {
            let n = st.jobs.lock().unwrap().remove(&id).ok_or("No such recording")?;
            let (reply, answer) = channel();
            st.engine.lock().unwrap().as_ref().ok_or("The capture stopped.")?.tx.send(Cmd::Stop { id: n, reply }).map_err(text)?;
            Ok(json!(answer.recv().map_err(text)??))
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
            if let Some(f) = project(&st, &id)?["output"].as_str() {
                use std::os::windows::process::CommandExt;
                std::process::Command::new("explorer").raw_arg(format!("/select,\"{f}\"")).spawn().map_err(text)?;
            }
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
            st.ui.lock().unwrap().recording = !(arg.is_null() || arg == json!(false) || arg == json!(0));
            emit(&app, "overlay", "recording", arg);
            ok
        }
        "editor-mode" => {
            let (w, on) = (panel(&app)?, arg == json!(true));
            let m = w.current_monitor().map_err(text)?.ok_or("No display")?;
            let (k, area, want) = (m.scale_factor(), m.work_area(), if on { EDITOR } else { PANEL });
            let (ww, wh) = (((want.0 * k) as i32).min(area.size.width as i32), ((want.1 * k) as i32).min(area.size.height as i32));
            let (p, s) = (w.outer_position().map_err(text)?, w.outer_size().map_err(text)?);
            let x = (p.x + s.width as i32 - ww).min(area.position.x + area.size.width as i32 - ww).max(area.position.x);
            let y = p.y.min(area.position.y + area.size.height as i32 - wh).max(area.position.y);
            w.set_size(PhysicalSize::new(ww as u32, wh as u32)).map_err(text)?;
            w.set_position(PhysicalPosition::new(x, y)).map_err(text)?;
            w.set_always_on_top(!on).map_err(text)?;
            if on { let _ = w.show(); let _ = w.set_focus(); }
            ok
        }
        "win-min" => { panel(&app)?.minimize().map_err(text)?; ok }
        "win-close" => { app.exit(0); ok }
        "overlay-hot" => ok, // handled by follow_mouse
        "overlay-drag" => {
            let at = app.cursor_position().map_err(text)?;
            let mut ui = st.ui.lock().unwrap();
            let was = ui.drag.is_some();
            ui.drag = match id.as_str() { _ if ui.recording => None, "move" => Some((false, at, ui.frame)), "size" => Some((true, at, ui.frame)), _ => None };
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

fn main() {
    let flag = |name: &str| std::env::args().find(|a| a.starts_with(name));
    let test = flag("--selftest").map(|a| a[2..].to_string());
    let visible = flag("--visible").is_some();
    let mut builder = tauri::Builder::default();
    if test.is_none() {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _, _| { if let Ok(w) = panel(app) { let _ = w.unminimize(); let _ = w.set_focus(); } }));
    }
    builder
        .plugin(tauri_plugin_global_shortcut::Builder::new().with_handler(|app, key, e| {
            if e.state() == ShortcutState::Pressed { emit(app, "main", if key.key == tauri_plugin_global_shortcut::Code::F9 { "toggle-record" } else { "save-replay" }, Value::Null); }
        }).build())
        .invoke_handler(tauri::generate_handler![daw, live, read_reel, save_file])
        .setup(move |app| {
            let h = app.handle().clone();
            let (data, videos) = match flag("--data=") { // tests keep their files away from the user's
                Some(d) => (PathBuf::from(&d[7..]), PathBuf::from(&d[7..]).join("videos")),
                // The same folder version 1 used, so older recordings show up.
                None => (app.path().data_dir()?.join("DawReel"), app.path().video_dir()?.join("DawReel")),
            };
            app.manage(App { ui: Default::default(), region: Default::default(), engine: Default::default(), jobs: Default::default(), data, videos, test: test.clone() });
            let st = app.state::<App>();
            load_settings(&h, &st)?;

            let page = |name: &str, url: &str| WebviewWindowBuilder::new(app, name, WebviewUrl::App(url.into()))
                .initialization_script(include_str!("../bridge.js"))
                .decorations(false).resizable(false).always_on_top(true).content_protected(!visible)
                .additional_browser_args("--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --autoplay-policy=no-user-gesture-required --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows");
            let url = st.test.as_ref().map_or("src/index.html".into(), |t| format!("src/index.html?{t}"));
            let main = page("main", &url).title("DawReel").inner_size(PANEL.0, PANEL.1).background_color(tauri::window::Color(16, 19, 15, 255)).build()?;
            if let Some(m) = main.primary_monitor()? {
                let (a, k) = (m.work_area(), m.scale_factor());
                let size = LogicalSize::new(PANEL.0, PANEL.1).to_physical::<i32>(k);
                main.set_position(PhysicalPosition::new(a.position.x + a.size.width as i32 - size.width - (24.0 * k) as i32, a.position.y + ((a.size.height as i32 - size.height) / 2).max(0)))?;
            }
            main.on_window_event({ let h = h.clone(); move |e| if let tauri::WindowEvent::Destroyed = e { h.exit(0) } });
            if st.test.is_some() { return Ok(()); }

            let overlay = page("overlay", "src/overlay.html").title("DawReel frame").transparent(true).shadow(false).skip_taskbar(true).focusable(false).focused(false).build()?;
            overlay.set_ignore_cursor_events(true)?;
            place(&h);
            let keys = app.global_shortcut();
            for k in ["ctrl+shift+f9", "ctrl+shift+f10"] { if let Err(e) = keys.register(k) { eprintln!("{k}: {e}"); } }
            std::thread::spawn({ let h = h.clone(); move || { std::thread::sleep(Duration::from_millis(800)); place(&h); follow_mouse(h) } });
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("DawReel could not start");
}
