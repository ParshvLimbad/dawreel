//! Records one display and what the computer plays. This part keeps the time: which picture belongs to which
//! frame, where sound goes, pauses and parts. win.rs and mac.rs do the capturing and write the files.
//! A take writes clip.mp4 (H.264 + AAC), sound.wav (32-bit float, exactly what was played) and, with a
//! microphone, voice.wav. A whole-screen recording is one MP4 with everything mixed.
use std::collections::VecDeque;
use std::fs::File;
use std::io::{BufWriter, Seek, SeekFrom, Write};
use std::path::PathBuf;
use std::sync::mpsc::{channel, Receiver, Sender, TryRecvError};
use std::sync::{Arc, Mutex};
use std::time::Duration;

#[cfg(windows)]
#[path = "win.rs"]
pub mod os;
#[cfg(target_os = "macos")]
#[path = "mac.rs"]
pub mod os;
use os::{now, Film, Screen};

type Result<T> = std::result::Result<T, String>;
fn io(e: std::io::Error) -> String { e.to_string() }

const SECOND: i64 = 10_000_000;
const FPS: i64 = 60;
const LATE: i64 = SECOND / 5; // nothing older than this is still on its way

/// Fractions of the display, as the page uses them.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Region { pub x: f64, pub y: f64, pub w: f64, pub h: f64 }

/// The same in pixels of the captured picture.
#[derive(Clone, Copy, Debug)]
pub struct Crop { pub x: u32, pub y: u32, pub w: u32, pub h: u32 }

/// The frame, the frame's height over the full width of the screen, or the whole screen.
#[derive(Clone, Copy, PartialEq)]
pub enum Kind { Slice, Wide, Full }

pub enum Cmd {
    /// `place` is a folder for a take and a file for a whole-screen recording.
    Start { id: u64, place: PathBuf, kind: Kind, reply: Sender<std::result::Result<(), String>> },
    Pause { id: u64, reply: Sender<std::result::Result<f64, String>> },
    /// Carries on where the frame is now. The size stays what it was.
    Resume { id: u64, reply: Sender<std::result::Result<(), String>> },
    Stop { id: u64, reply: Sender<std::result::Result<f64, String>> },
    Cancel(u64),
    Quit,
}

#[derive(Default)]
pub struct Live { pub pixels: Vec<u8>, pub size: (u32, u32), pub peak: f32, pub mic: f32, pub wanted: bool, pub full: bool, pub info: String, pub ended: Option<String> }

pub struct Engine { pub tx: Sender<Cmd>, pub live: Arc<Mutex<Live>>, thread: Option<std::thread::JoinHandle<()>> }

impl Engine {
    /// Records the display whose top left corner is at `at`.
    pub fn open(at: (i32, i32), scale: f64, region: Arc<Mutex<Region>>, mic: Option<String>, full: bool) -> Result<Engine> {
        let (tx, rx) = channel();
        let (ready, opened) = channel();
        let live = Arc::new(Mutex::new(Live { full, ..Default::default() }));
        let shared = live.clone();
        let thread = std::thread::spawn(move || {
            let _inside = os::Thread::enter();
            let end = match Screen::open(at.0, at.1, scale, mic) {
                Ok(screen) => {
                    shared.lock().unwrap().info = screen.info.clone();
                    let _ = ready.send(Ok(()));
                    Capture { screen, region, live: shared.clone() }.run(rx)
                }
                Err(e) => { let _ = ready.send(Err(e)); Ok(()) }
            };
            if let Err(e) = end { shared.lock().unwrap().ended = Some(e); }
        });
        match opened.recv_timeout(Duration::from_secs(if cfg!(target_os = "macos") { 200 } else { 12 })) {
            Ok(Ok(())) => Ok(Engine { tx, live, thread: Some(thread) }),
            Ok(Err(e)) => Err(e),
            Err(_) => Err("The screen capture did not start.".into()),
        }
    }
}
impl Drop for Engine {
    fn drop(&mut self) {
        let _ = self.tx.send(Cmd::Quit);
        if let Some(t) = self.thread.take() { let _ = t.join(); }
    }
}

/* ---------- uncompressed copy of the sound ---------- */

struct Wav { file: BufWriter<File>, bytes: u32 }
impl Wav {
    fn create(path: PathBuf, rate: u32) -> std::io::Result<Wav> {
        let mut file = BufWriter::new(File::create(path)?);
        file.write_all(b"RIFF\0\0\0\0WAVEfmt \x10\0\0\0\x03\0\x02\0")?;
        for v in [rate, rate * 8] { file.write_all(&v.to_le_bytes())?; }
        file.write_all(b"\x08\0\x20\0data\0\0\0\0")?;
        Ok(Wav { file, bytes: 0 })
    }
    fn add(&mut self, x: &[f32]) -> std::io::Result<()> {
        for v in x { self.file.write_all(&v.to_le_bytes())?; }
        self.bytes += x.len() as u32 * 4;
        Ok(())
    }
    fn finish(mut self) -> std::io::Result<()> {
        for (at, v) in [(4, self.bytes + 36), (40, self.bytes)] { self.file.seek(SeekFrom::Start(at))?; self.file.write_all(&v.to_le_bytes())?; }
        self.file.flush()
    }
}

/* ---------- one recording ---------- */

/// Music and voice together can pass full level; this rounds the peaks off instead of cutting them.
fn soft(v: f32) -> f32 { if v.abs() <= 0.8 { v } else { v.signum() * (0.8 + 0.2 * ((v.abs() - 0.8) / 0.2).tanh()) } }

/// One sound source of a recording. `part` is the sample its current part began at.
struct Track { wav: Option<Wav>, samples: i64, part: i64, fresh: bool }
impl Track { fn new(wav: Option<Wav>) -> Track { Track { wav, samples: 0, part: 0, fresh: true } } }

struct Job {
    id: u64, place: PathBuf, kind: Kind, from: i64, end: Option<i64>, paused: Option<i64>, crop: Crop, film: Film,
    rate: i64, frames: i64, encoded: i64,
    tracks: Vec<Track>, // what the computer plays, then the microphone if there is one
    mix: Option<[VecDeque<f32>; 2]>,
}

impl Job {
    fn start(cap: &Capture, id: u64, place: PathBuf, kind: Kind) -> Result<Job> {
        std::fs::create_dir_all(if kind == Kind::Full { place.parent().unwrap_or(&place) } else { &place }).map_err(io)?;
        let mut r = *cap.region.lock().unwrap();
        if kind != Kind::Slice { r.x = 0.0; r.w = 1.0; }
        if kind == Kind::Full { r.y = 0.0; r.h = 1.0; }
        let crop = cap.crop(r);
        let file = if kind == Kind::Full { place.clone() } else { place.join("clip.mp4") };
        let film = Film::create(&cap.screen, &file, crop.w, crop.h, match kind {
            Kind::Slice => 16_000_000,
            Kind::Wide => 28_000_000,
            Kind::Full => (crop.w * crop.h * 6).clamp(8_000_000, 40_000_000), // about 5 GB an hour at 1080p
        })?;
        let rate = cap.screen.rate;
        let wav = |name: &str| -> Result<Option<Wav>> { Ok(if kind == Kind::Full { None } else { Some(Wav::create(place.join(name), rate).map_err(io)?) }) };
        let mut tracks = vec![Track::new(wav("sound.wav")?)];
        if cap.screen.has_mic() { tracks.push(Track::new(wav("voice.wav")?)); }
        let mix = (kind == Kind::Full && tracks.len() > 1).then(Default::default);
        Ok(Job { id, place, kind, from: now(), end: None, paused: None, crop, film, rate: rate as i64, frames: 0, encoded: 0, tracks, mix })
    }

    /// Writes the current picture for every 1/60 s slot before `until`.
    fn fill(&mut self, cap: &Capture, until: i64) -> Result<()> {
        if self.paused.is_some() { return Ok(()); }
        while self.from + self.frames * SECOND / FPS < until {
            self.film.picture(&cap.screen, self.crop, self.frames)?;
            self.frames += 1;
        }
        Ok(())
    }

    fn encode(&mut self, x: &[f32]) -> Result<()> {
        for part in x.chunks(9600) {
            self.film.sound(part, self.encoded)?;
            self.encoded += part.len() as i64 / 2;
        }
        Ok(())
    }

    fn put(&mut self, track: usize, x: &[f32]) -> Result<()> {
        let t = &mut self.tracks[track];
        if let Some(w) = &mut t.wav { w.add(x).map_err(io)?; }
        t.samples += x.len() as i64 / 2;
        let Some(mix) = &mut self.mix else { return if track == 0 { self.encode(x) } else { Ok(()) } };
        mix[track].extend(x);
        let n = mix[0].len().min(mix[1].len());
        let [a, b] = mix;
        let both: Vec<f32> = a.drain(..n).zip(b.drain(..n)).map(|(a, b)| soft(a + b)).collect();
        self.encode(&both)
    }

    /// Some systems send nothing while nothing plays, so gaps become silence.
    fn hush(&mut self, until: i64) -> Result<()> {
        for i in 0..self.tracks.len() { self.hush_one(i, until)?; }
        Ok(())
    }
    fn hush_one(&mut self, track: usize, until: i64) -> Result<()> {
        if self.paused.is_some() { return Ok(()); }
        let until = self.end.map_or(until, |e| until.min(e)); // a part that is ending gets nothing past its end
        let missing = (until - self.from) * self.rate / SECOND - self.tracks[track].samples;
        if missing > 0 { self.put(track, &vec![0.0; missing as usize * 2])?; }
        Ok(())
    }

    fn hear(&mut self, track: usize, at: i64, x: &[f32]) -> Result<()> {
        if self.paused.is_some() || track >= self.tracks.len() { return Ok(()); }
        let (samples, fresh) = (self.tracks[track].samples, self.tracks[track].fresh);
        let off = (at - self.from) * self.rate / SECOND - samples;
        let slack = self.rate * 3 / 100;
        if off > slack || (fresh && off > 0) { self.hush_one(track, at)?; }
        let skip = if off < -slack || fresh { (-off).max(0) as usize * 2 } else { 0 };
        if skip >= x.len() { return Ok(()); }
        self.tracks[track].fresh = false;
        // 5 ms ramps where a part begins and ends, so the joins do not click.
        let (first, part, ramp) = (self.tracks[track].samples, self.tracks[track].part, self.rate / 200);
        let limit = self.end.map_or(i64::MAX, |e| (e - self.from) * self.rate / SECOND);
        let mut x = x[skip..].to_vec();
        x.truncate((limit - first).max(0).min(x.len() as i64 / 2) as usize * 2);
        for (i, s) in x.iter_mut().enumerate() {
            let at = first + i as i64 / 2;
            let edge = (at - part).min(limit - at);
            if edge < ramp { *s *= edge as f32 / ramp as f32; }
        }
        self.put(track, &x)
    }

    fn pause(&mut self, cap: &Capture, end: i64) -> Result<f64> {
        self.fill(cap, end)?;
        self.hush(end)?;
        self.end = None;
        self.paused = Some(end);
        Ok(self.frames as f64 / FPS as f64)
    }
    /// The time in between never happened: the next part starts right after the last one.
    fn resume(&mut self, cap: &Capture) {
        let Some(at) = self.paused.take() else { return };
        self.from += now() - at;
        for t in &mut self.tracks { t.part = t.samples; t.fresh = true; }
        if self.kind != Kind::Full {
            let to = cap.crop(*cap.region.lock().unwrap());
            if self.kind == Kind::Slice { self.crop.x = to.x.min(cap.screen.width - self.crop.w); }
            self.crop.y = to.y.min(cap.screen.height - self.crop.h);
        }
    }

    fn finish(self) -> Result<f64> {
        self.film.finish()?;
        for t in self.tracks { if let Some(w) = t.wav { w.finish().map_err(io)?; } }
        Ok(self.frames as f64 / FPS as f64)
    }
    fn discard(self) {
        let (place, full) = (self.place.clone(), self.kind == Kind::Full);
        let _ = self.finish();
        let _ = if full { std::fs::remove_file(place) } else { std::fs::remove_dir_all(place) };
    }
}

/* ---------- the capture itself ---------- */

/// A quick scaled-down copy of BGRA pixels as RGBA.
fn shrink(data: *const u8, pitch: usize, w: usize, h: usize, pw: usize, ph: usize) -> Vec<u8> {
    let mut out = Vec::with_capacity(pw * ph * 4);
    for y in 0..ph {
        // Safety: every x and y below stays inside the w x h picture.
        let row = unsafe { std::slice::from_raw_parts(data.add(y * h / ph * pitch), w * 4) };
        for x in 0..pw {
            let p = (x * w / pw).min(w - 2) * 4;
            let mix = |c: usize| ((row[p + c] as u16 + row[p + c + 4 * (w > pw) as usize] as u16) / 2) as u8;
            out.extend_from_slice(&[mix(2), mix(1), mix(0), 255]);
        }
    }
    out
}

struct Capture { screen: Screen, region: Arc<Mutex<Region>>, live: Arc<Mutex<Live>> }

impl Capture {
    fn crop(&self, r: Region) -> Crop {
        let (sw, sh) = (self.screen.width, self.screen.height);
        let even = |v: f64, max: u32| (v.max(2.0) as u32).min(max) & !1;
        let (w, h) = (even(r.w * sw as f64, sw), even(r.h * sh as f64, sh));
        Crop { x: ((r.x * sw as f64).round().max(0.0) as u32).min(sw - w), y: ((r.y * sh as f64).round().max(0.0) as u32).min(sh - h), w, h }
    }

    fn preview(&mut self) -> Result<()> {
        let full = self.live.lock().unwrap().full;
        let b = self.crop(if full { Region { x: 0.0, y: 0.0, w: 1.0, h: 1.0 } } else { *self.region.lock().unwrap() });
        let (pw, ph) = if full { (320, (320 * self.screen.height / self.screen.width) as usize & !1) } else { (180, 320) };
        let out = self.screen.look(b, pw, ph)?;
        let mut live = self.live.lock().unwrap();
        live.pixels = out;
        live.size = (pw as u32, ph as u32);
        live.wanted = false;
        Ok(())
    }

    /// Everything that is waiting, for every recording.
    fn listen(&mut self, jobs: &mut [Job], peaks: &mut [VecDeque<(i64, f32)>; 2]) -> Result<()> {
        let heard = [(0, self.screen.sound()?), (1, self.screen.mic())];
        for (track, packets) in heard {
            for (at, x) in packets {
                for j in jobs.iter_mut() { j.hear(track, at, &x)?; }
                peaks[track].push_back((at, x.iter().fold(0.0, |m, v| m.max(v.abs()))));
            }
        }
        Ok(())
    }

    /// Ends a part 50 ms from now: the system may hand over sound a little ahead of time, so an end right now would
    /// come too late to cut and fade it.
    fn wind_down(&mut self, jobs: &mut [Job], i: usize, peaks: &mut [VecDeque<(i64, f32)>; 2]) -> Result<f64> {
        let end = now() + SECOND / 20;
        jobs[i].end = Some(end);
        while now() < end + SECOND / 25 { self.listen(jobs, peaks)?; std::thread::sleep(Duration::from_millis(5)); }
        self.listen(jobs, peaks)?;
        jobs[i].pause(self, end)
    }

    fn run(&mut self, rx: Receiver<Cmd>) -> Result<()> {
        let mut jobs: Vec<Job> = vec![];
        let end = self.cycle(rx, &mut jobs);
        // A long recording is worth keeping whatever ended the capture.
        for j in jobs { if j.kind == Kind::Full { let _ = j.finish(); } else { j.discard(); } }
        end
    }

    fn cycle(&mut self, rx: Receiver<Cmd>, jobs: &mut Vec<Job>) -> Result<()> {
        let mut peaks: [VecDeque<(i64, f32)>; 2] = Default::default();
        let mut shown: Option<Region> = None; // what the last preview showed; None when the picture has changed since
        loop {
            if let Some(why) = self.screen.ended() { return Err(why); }
            // Pictures: until a new one arrives, every slot shows the one before it.
            while let Some(at) = self.screen.next()? {
                for j in jobs.iter_mut() { j.fill(self, at)?; }
                self.screen.take()?;
                shown = None;
            }
            self.listen(jobs, &mut peaks)?;
            let t = now();
            for j in jobs.iter_mut() { j.fill(self, t - LATE)?; j.hush(t - LATE)?; }
            for p in &mut peaks { while p.front().is_some_and(|p| p.0 < t - SECOND / 10) { p.pop_front(); } }
            let top = |p: &VecDeque<(i64, f32)>| p.iter().fold(0.0f32, |m, p| m.max(p.1));
            let wanted = { let mut l = self.live.lock().unwrap(); l.peak = top(&peaks[0]); l.mic = top(&peaks[1]); l.wanted };
            if wanted {
                let r = *self.region.lock().unwrap();
                if shown == Some(r) { self.live.lock().unwrap().wanted = false; } else { self.preview()?; shown = Some(r); }
            }

            match rx.try_recv() {
                Ok(Cmd::Start { id, place, kind, reply }) => {
                    let _ = reply.send(Job::start(self, id, place, kind).map(|j| jobs.push(j)));
                }
                Ok(Cmd::Pause { id, reply }) => if let Some(i) = jobs.iter().position(|j| j.id == id) {
                    if jobs[i].paused.is_some() { let _ = reply.send(Ok(jobs[i].frames as f64 / FPS as f64)); continue; }
                    let _ = reply.send(self.wind_down(jobs, i, &mut peaks));
                },
                Ok(Cmd::Resume { id, reply }) => if let Some(i) = jobs.iter().position(|j| j.id == id) {
                    jobs[i].resume(self);
                    let _ = reply.send(Ok(()));
                },
                Ok(Cmd::Stop { id, reply }) => if let Some(i) = jobs.iter().position(|j| j.id == id) {
                    if jobs[i].paused.is_none() { self.wind_down(jobs, i, &mut peaks)?; }
                    let _ = reply.send(jobs.remove(i).finish());
                },
                Ok(Cmd::Cancel(id)) => if let Some(i) = jobs.iter().position(|j| j.id == id) { jobs.remove(i).discard(); },
                Ok(Cmd::Quit) | Err(TryRecvError::Disconnected) => return Ok(()),
                // Nothing is written while idle, so there is no need to look as often.
                Err(TryRecvError::Empty) => std::thread::sleep(Duration::from_millis(if jobs.iter().any(|j| j.paused.is_none()) { 2 } else { 10 })),
            }
        }
    }
}
