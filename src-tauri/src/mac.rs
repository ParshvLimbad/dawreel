//! macOS: thin Rust side of mac.m, with the same functions as win.rs.
use std::ffi::{c_char, c_int, c_void, CStr, CString};
use std::net::Ipv4Addr;
use std::path::Path;

use super::Crop;

type Res<T> = Result<T, String>;
const TEXT: usize = 4096;

extern "C" {
    fn dr_now() -> i64;
    fn dr_clock(out: *mut u32);
    fn dr_microphones(out: *mut c_char, size: c_int);
    fn dr_addresses(out: *mut c_char, size: c_int);
    fn dr_open(x: f64, y: f64, mic: *const c_char, own: c_int, w: *mut c_int, h: *mut c_int, info: *mut c_char, why: *mut c_char, size: c_int) -> *mut c_void;
    fn dr_close(p: *mut c_void);
    fn dr_ended(p: *mut c_void, why: *mut c_char, size: c_int) -> c_int;
    fn dr_next(p: *mut c_void, at: *mut i64) -> c_int;
    fn dr_take(p: *mut c_void);
    fn dr_sound(p: *mut c_void, voice: c_int, at: *mut i64, data: *mut *mut f32) -> c_int;
    fn dr_lock(p: *mut c_void, pitch: *mut c_int) -> *const u8;
    fn dr_unlock(p: *mut c_void);
    fn dr_film(path: *const c_char, w: c_int, h: c_int, bitrate: c_int, why: *mut c_char, size: c_int) -> *mut c_void;
    fn dr_film_picture(p: *mut c_void, screen: *mut c_void, x: c_int, y: c_int, n: i64, why: *mut c_char, size: c_int) -> c_int;
    fn dr_film_sound(p: *mut c_void, x: *const f32, frames: c_int, at: i64, why: *mut c_char, size: c_int) -> c_int;
    fn dr_film_finish(p: *mut c_void, frames: i64, why: *mut c_char, size: c_int) -> c_int;
    fn dr_pick_folder(from: *const c_char, out: *mut c_char, size: c_int);
    fn dr_aac(x: *const f32, frames: c_int, rate: c_int, bits: c_int, out: *mut u8, room: i64) -> i64;
    fn arc4random_buf(out: *mut c_void, size: usize);
    fn free(p: *mut c_void);
}

/// Runs a call that fills in a text.
fn written<T>(f: impl FnOnce(*mut c_char, c_int) -> T) -> (T, String) {
    let mut b = vec![0u8; TEXT];
    let v = f(b.as_mut_ptr() as _, TEXT as c_int);
    b[TEXT - 1] = 0;
    (v, CStr::from_bytes_until_nul(&b).map(|t| t.to_string_lossy().into_owned()).unwrap_or_default())
}
fn worked((ok, why): (c_int, String)) -> Res<()> { if ok == 1 { Ok(()) } else { Err(why) } }
fn pairs(all: String) -> Vec<(String, String)> { all.lines().filter_map(|l| l.split_once('\t')).map(|(a, b)| (a.into(), b.into())).collect() }

pub struct Thread;
impl Thread { pub fn enter() -> Thread { Thread } }

pub fn now() -> i64 { unsafe { dr_now() } }
pub fn clock() -> [u32; 6] { let mut t = [0; 6]; unsafe { dr_clock(t.as_mut_ptr()) }; t }
pub fn show(file: &Path) -> std::io::Result<()> { std::process::Command::new("/usr/bin/open").arg("-R").arg(file).spawn().map(|_| ()) }
pub fn random(out: &mut [u8]) -> Res<()> { unsafe { arc4random_buf(out.as_mut_ptr() as _, out.len()) }; Ok(()) }
pub fn microphones() -> Vec<(String, String)> { pairs(written(|b, n| unsafe { dr_microphones(b, n) }).1) }
pub fn addresses() -> Vec<(String, Ipv4Addr)> { pairs(written(|b, n| unsafe { dr_addresses(b, n) }).1).into_iter().filter_map(|(n, a)| Some((n, a.parse().ok()?))).collect() }

/// Asks for a folder with the system's own dialog.
pub fn pick_folder(from: Option<&str>) -> Option<String> {
    let from = CString::new(from.unwrap_or("")).ok()?;
    Some(written(|b, n| unsafe { dr_pick_folder(from.as_ptr(), b, n) }).1).filter(|p| !p.is_empty())
}

/// Interleaved stereo to AAC: [u32 size][packet] for every packet.
pub fn aac(x: &[f32], rate: u32, bits: u32) -> Res<Vec<u8>> {
    let mut out = vec![0u8; x.len() + 65536]; // far more than 192 kbit/s needs
    let n = unsafe { dr_aac(x.as_ptr(), x.len() as c_int / 2, rate as c_int, bits as c_int, out.as_mut_ptr(), out.len() as i64) };
    if n < 0 { return Err("macOS could not encode the sound.".into()); }
    out.truncate(n as usize);
    Ok(out)
}

pub struct Screen { pub width: u32, pub height: u32, pub rate: u32, pub info: String, p: *mut c_void, mic: bool }

impl Screen {
    /// The display whose top left corner is at (x, y).
    pub fn open(x: i32, y: i32, scale: f64, mic: Option<String>) -> Res<Screen> {
        let id = mic.map(|m| CString::new(m).unwrap_or_default());
        let own = !std::env::args().any(|a| a == "--visible");
        let (mut w, mut h) = (0, 0);
        let ((p, info), why) = written(|why, n| written(|info, _| unsafe {
            dr_open(x as f64 / scale, y as f64 / scale, id.as_ref().map_or(std::ptr::null(), |m| m.as_ptr()), own as c_int, &mut w, &mut h, info, why, n)
        }));
        if p.is_null() { return Err(why); }
        let mut s = Screen { width: w as u32, height: h as u32, rate: 48000, info, p, mic: id.is_some() };
        s.take()?;
        Ok(s)
    }
    /// Why the capture ended, if it did.
    pub fn ended(&self) -> Option<String> { let (e, why) = written(|b, n| unsafe { dr_ended(self.p, b, n) }); (e == 1).then_some(why) }
    /// When the next waiting picture was shown.
    pub fn next(&mut self) -> Res<Option<i64>> { let mut at = 0; Ok((unsafe { dr_next(self.p, &mut at) } == 1).then_some(at)) }
    /// Makes that picture the current one.
    pub fn take(&mut self) -> Res<()> { unsafe { dr_take(self.p) }; Ok(()) }

    fn heard(&self, voice: c_int) -> Vec<(i64, Vec<f32>)> {
        let mut out = vec![];
        loop {
            let (mut at, mut data) = (0, std::ptr::null_mut());
            let n = unsafe { dr_sound(self.p, voice, &mut at, &mut data) };
            if n <= 0 { return out; }
            // Safety: dr_sound hands over n stereo frames that are ours to free.
            unsafe { out.push((at, std::slice::from_raw_parts(data, n as usize * 2).to_vec())); free(data as _); }
        }
    }
    pub fn sound(&mut self) -> Res<Vec<(i64, Vec<f32>)>> { Ok(self.heard(0)) }
    pub fn has_mic(&self) -> bool { self.mic }
    pub fn mic(&mut self) -> Vec<(i64, Vec<f32>)> { if self.mic { self.heard(1) } else { vec![] } }

    /// Part of the current picture, scaled to pw x ph, as RGBA.
    pub fn look(&mut self, c: Crop, pw: usize, ph: usize) -> Res<Vec<u8>> {
        let mut pitch = 0;
        let p = unsafe { dr_lock(self.p, &mut pitch) };
        if p.is_null() { return Err("The picture could not be read.".into()); }
        let out = super::shrink(unsafe { p.add(c.y as usize * pitch as usize + c.x as usize * 4) }, pitch as usize, c.w as usize, c.h as usize, pw, ph);
        unsafe { dr_unlock(self.p) };
        Ok(out)
    }
}
impl Drop for Screen { fn drop(&mut self) { unsafe { dr_close(self.p) } } }

pub struct Film { p: *mut c_void, frames: i64 }

impl Film {
    pub fn create(_: &Screen, file: &Path, w: u32, h: u32, bitrate: u32) -> Res<Film> {
        let path = CString::new(file.to_string_lossy().as_bytes()).map_err(|e| e.to_string())?;
        let (p, why) = written(|b, n| unsafe { dr_film(path.as_ptr(), w as c_int, h as c_int, bitrate as c_int, b, n) });
        if p.is_null() { Err(why) } else { Ok(Film { p, frames: 0 }) }
    }
    /// The current picture as frame `n`.
    pub fn picture(&mut self, cap: &Screen, c: Crop, n: i64) -> Res<()> {
        self.frames = n + 1;
        worked(written(|b, s| unsafe { dr_film_picture(self.p, cap.p, c.x as c_int, c.y as c_int, n, b, s) }))
    }
    /// Interleaved stereo that starts `at` samples into the recording.
    pub fn sound(&mut self, x: &[f32], at: i64) -> Res<()> { worked(written(|b, s| unsafe { dr_film_sound(self.p, x.as_ptr(), x.len() as c_int / 2, at, b, s) })) }
    pub fn finish(self) -> Res<()> { worked(written(|b, s| unsafe { dr_film_finish(self.p, self.frames, b, s) })) }
}
