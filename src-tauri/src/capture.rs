//! Records one display with Windows Graphics Capture and the system sound with WASAPI loopback.
//! Both streams are stamped by the same clock (QPC, 100 ns units), which is what keeps them in sync.
//! A take writes clip.mp4 (H.264 + AAC), sound.wav (32-bit float, exactly what Windows played) and, with a
//! microphone, voice.wav. A whole-screen recording is one MP4 with everything mixed.
use std::collections::VecDeque;
use std::fs::File;
use std::io::{BufWriter, Seek, SeekFrom, Write};
use std::path::PathBuf;
use std::sync::mpsc::{channel, Receiver, Sender, TryRecvError};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use windows::core::{factory, Interface, Result, HSTRING};
use windows::Win32::Devices::FunctionDiscovery::PKEY_Device_FriendlyName;
use windows::Foundation::TypedEventHandler;
use windows::Graphics::Capture::*;
use windows::Graphics::DirectX::Direct3D11::IDirect3DDevice;
use windows::Graphics::DirectX::DirectXPixelFormat;
use windows::Security::Authorization::AppCapabilityAccess::AppCapabilityAccessStatus;
use windows::Win32::Foundation::HMODULE;
use windows::Win32::Graphics::Direct3D::D3D_DRIVER_TYPE_HARDWARE;
use windows::Win32::Graphics::Direct3D11::*;
use windows::Win32::Graphics::Dxgi::Common::{DXGI_FORMAT_B8G8R8A8_UNORM, DXGI_SAMPLE_DESC};
use windows::Win32::Graphics::Dxgi::IDXGIDevice;
use windows::Win32::Graphics::Gdi::HMONITOR;
use windows::Win32::Media::Audio::*;
use windows::Win32::Media::MediaFoundation::*;
use windows::Win32::Media::{timeBeginPeriod, timeEndPeriod};
use windows::Win32::System::Com::*;
use windows::Win32::System::Performance::{QueryPerformanceCounter, QueryPerformanceFrequency};
use windows::Win32::System::WinRT::Direct3D11::{CreateDirect3D11DeviceFromDXGIDevice, IDirect3DDxgiInterfaceAccess};
use windows::Win32::System::WinRT::Graphics::Capture::IGraphicsCaptureItemInterop;

const SECOND: i64 = 10_000_000;
const FPS: i64 = 60;
const LATE: i64 = SECOND / 5; // nothing older than this is still on its way

/// Fractions of the display, as the page uses them.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Region { pub x: f64, pub y: f64, pub w: f64, pub h: f64 }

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
    pub fn open(monitor: isize, region: Arc<Mutex<Region>>, mic: Option<String>, full: bool) -> std::result::Result<Engine, String> {
        let (tx, rx) = channel();
        let (ready, opened) = channel();
        let live = Arc::new(Mutex::new(Live { full, ..Default::default() }));
        let shared = live.clone();
        let thread = std::thread::spawn(move || unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            let _ = MFStartup(MF_VERSION, MFSTARTUP_FULL);
            timeBeginPeriod(1);
            let end = match Capture::open(HMONITOR(monitor as _), region, shared.clone(), mic) {
                Ok(mut c) => { let _ = ready.send(Ok(())); let r = c.run(rx); drop(c); r }
                Err(e) => { let _ = ready.send(Err(e.message())); Ok(()) }
            };
            if let Err(e) = end { shared.lock().unwrap().ended = Some(e.message()); }
            timeEndPeriod(1);
            let _ = MFShutdown();
            CoUninitialize();
        });
        match opened.recv_timeout(Duration::from_secs(8)) {
            Ok(Ok(())) => Ok(Engine { tx, live, thread: Some(thread) }),
            Ok(Err(e)) => Err(e),
            Err(_) => Err("Windows did not start the capture.".into()),
        }
    }
}
impl Drop for Engine {
    fn drop(&mut self) {
        let _ = self.tx.send(Cmd::Quit);
        if let Some(t) = self.thread.take() { let _ = t.join(); }
    }
}

fn now() -> i64 {
    unsafe {
        let (mut c, mut f) = (0, 0);
        let _ = QueryPerformanceCounter(&mut c);
        let _ = QueryPerformanceFrequency(&mut f);
        (c as i128 * SECOND as i128 / f as i128) as i64
    }
}

/* ---------- system sound and microphone ---------- */

struct Sound { client: IAudioClient, capture: IAudioCaptureClient, rate: u32, info: String, early: std::cell::Cell<i64> }

impl Sound {
    /// What Windows plays, at the device's own rate. AAC only takes 44.1 or 48 kHz.
    unsafe fn system() -> Result<Sound> {
        let device = Self::devices()?.GetDefaultAudioEndpoint(eRender, eConsole)?;
        Self::open(&device, AUDCLNT_STREAMFLAGS_LOOPBACK, None)
    }
    unsafe fn microphone(id: &str, rate: u32) -> Result<Sound> { Self::open(&Self::devices()?.GetDevice(&HSTRING::from(id))?, 0, Some(rate)) }
    unsafe fn devices() -> Result<IMMDeviceEnumerator> { CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL) }

    unsafe fn open(device: &IMMDevice, extra: u32, rate: Option<u32>) -> Result<Sound> {
        let client: IAudioClient = device.Activate(CLSCTX_ALL, None)?;
        let mix = client.GetMixFormat()?;
        let (own, channels, bits) = ((*mix).nSamplesPerSec, (*mix).nChannels, (*mix).wBitsPerSample);
        CoTaskMemFree(Some(mix as _));
        let out = rate.unwrap_or(if own == 44100 { 44100 } else { 48000 });
        let want = WAVEFORMATEX { wFormatTag: 3, nChannels: 2, nSamplesPerSec: out, nAvgBytesPerSec: out * 8, nBlockAlign: 8, wBitsPerSample: 32, cbSize: 0 };
        let flags = extra | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY;
        client.Initialize(AUDCLNT_SHAREMODE_SHARED, flags, 2 * SECOND, 0, &want, None)?;
        let capture = client.GetService()?;
        client.Start()?;
        Ok(Sound { client, capture, early: Default::default(), rate: out, info: format!("device {own} Hz, {channels} ch, {bits} bit; recorded {out} Hz, 2 ch, 32 bit float") })
    }
    /// Every waiting packet as (time of its first sample, interleaved stereo).
    /// Windows stamps sound with the moment it will be heard. Outputs with a long delay (Bluetooth, some monitors)
    /// are up to half a second ahead that way, while the picture is not, so that delay is taken off again, but for the 25 ms any output has.
    unsafe fn read(&self) -> Result<Vec<(i64, Vec<f32>)>> {
        let mut out = vec![];
        while self.capture.GetNextPacketSize()? > 0 {
            let (mut data, mut frames, mut flags, mut at) = (std::ptr::null_mut(), 0, 0, 0);
            self.capture.GetBuffer(&mut data, &mut frames, &mut flags, None, Some(&mut at))?;
            let n = frames as usize * 2;
            let samples = if flags & AUDCLNT_BUFFERFLAGS_SILENT.0 as u32 != 0 { vec![0.0; n] } else { std::slice::from_raw_parts(data as *const f32, n).to_vec() };
            self.capture.ReleaseBuffer(frames)?;
            out.push((at as i64, samples));
        }
        if let Some((at, x)) = out.last() {
            let ahead = at + x.len() as i64 / 2 * SECOND / self.rate as i64 - now();
            if ahead > SECOND * 6 / 100 { self.early.set(self.early.get().max(ahead - SECOND / 40)); }
        }
        for p in &mut out { p.0 -= self.early.get(); }
        Ok(out)
    }
}
/// Every microphone Windows has switched on, as (id, name).
pub fn microphones() -> Vec<(String, String)> {
    std::thread::spawn(|| unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        let found = (|| -> Result<Vec<(String, String)>> {
            let all = Sound::devices()?.EnumAudioEndpoints(eCapture, DEVICE_STATE_ACTIVE)?;
            let mut out = vec![];
            for i in 0..all.GetCount()? {
                let d = all.Item(i)?;
                let id = d.GetId()?;
                let name = d.OpenPropertyStore(STGM_READ)?.GetValue(&PKEY_Device_FriendlyName)?.to_string();
                out.push((id.to_string().unwrap_or_default(), name));
                CoTaskMemFree(Some(id.0 as _));
            }
            Ok(out)
        })();
        CoUninitialize();
        found.unwrap_or_default()
    }).join().unwrap_or_default()
}
impl Drop for Sound { fn drop(&mut self) { unsafe { let _ = self.client.Stop(); } } }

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
    id: u64, place: PathBuf, kind: Kind, from: i64, end: Option<i64>, paused: Option<i64>, crop: D3D11_BOX,
    writer: IMFSinkWriter, video: u32, audio: u32, pool: IMFVideoSampleAllocatorEx,
    rate: i64, frames: i64, encoded: i64,
    tracks: Vec<Track>, // what Windows plays, then the microphone if there is one
    mix: Option<[VecDeque<f32>; 2]>,
}

fn pair(a: u32, b: u32) -> u64 { ((a as u64) << 32) | b as u64 }

impl Job {
    unsafe fn start(cap: &Capture, id: u64, place: PathBuf, kind: Kind) -> Result<Job> {
        std::fs::create_dir_all(if kind == Kind::Full { place.parent().unwrap_or(&place) } else { &place })?;
        let mut r = *cap.region.lock().unwrap();
        if kind != Kind::Slice { r.x = 0.0; r.w = 1.0; }
        if kind == Kind::Full { r.y = 0.0; r.h = 1.0; }
        let crop = cap.crop(r);
        let (w, h) = (crop.right - crop.left, crop.bottom - crop.top);

        let mut attrs = None;
        MFCreateAttributes(&mut attrs, 4)?;
        let attrs = attrs.unwrap();
        attrs.SetUnknown(&MF_SINK_WRITER_D3D_MANAGER, &cap.manager)?;
        attrs.SetUINT32(&MF_READWRITE_ENABLE_HARDWARE_TRANSFORMS, 1)?;
        attrs.SetUINT32(&MF_SINK_WRITER_DISABLE_THROTTLING, 1)?;
        let writer = MFCreateSinkWriterFromURL(&HSTRING::from(if kind == Kind::Full { place.clone() } else { place.join("clip.mp4") }.as_path()), None, &attrs)?;

        let picture = |sub: &windows::core::GUID| -> Result<IMFMediaType> {
            let t = MFCreateMediaType()?;
            t.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video)?;
            t.SetGUID(&MF_MT_SUBTYPE, sub)?;
            t.SetUINT32(&MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive.0 as u32)?;
            t.SetUINT64(&MF_MT_FRAME_SIZE, pair(w, h))?;
            t.SetUINT64(&MF_MT_FRAME_RATE, pair(FPS as u32, 1))?;
            t.SetUINT64(&MF_MT_PIXEL_ASPECT_RATIO, pair(1, 1))?;
            Ok(t)
        };
        let out = picture(&MFVideoFormat_H264)?;
        out.SetUINT32(&MF_MT_AVG_BITRATE, match kind {
            Kind::Slice => 16_000_000,
            Kind::Wide => 28_000_000,
            Kind::Full => (w * h * 6).clamp(8_000_000, 40_000_000), // about 5 GB an hour at 1080p
        })?;
        out.SetUINT32(&MF_MT_MPEG2_PROFILE, eAVEncH264VProfile_High.0 as u32)?;
        out.SetUINT32(&MF_MT_MAX_KEYFRAME_SPACING, FPS as u32)?;
        out.SetUINT32(&MF_MT_YUV_MATRIX, MFVideoTransferMatrix_BT709.0 as u32)?;
        out.SetUINT32(&MF_MT_VIDEO_PRIMARIES, MFVideoPrimaries_BT709.0 as u32)?;
        out.SetUINT32(&MF_MT_TRANSFER_FUNCTION, MFVideoTransFunc_709.0 as u32)?;
        out.SetUINT32(&MF_MT_VIDEO_NOMINAL_RANGE, MFNominalRange_16_235.0 as u32)?;
        let video = writer.AddStream(&out)?;
        let raw = picture(&MFVideoFormat_ARGB32)?;
        writer.SetInputMediaType(video, &raw, None)?;

        let sound = |sub: &windows::core::GUID, block: u32, per_second: u32| -> Result<IMFMediaType> {
            let t = MFCreateMediaType()?;
            t.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Audio)?;
            t.SetGUID(&MF_MT_SUBTYPE, sub)?;
            t.SetUINT32(&MF_MT_AUDIO_BITS_PER_SAMPLE, 16)?;
            t.SetUINT32(&MF_MT_AUDIO_SAMPLES_PER_SECOND, cap.sound.rate)?;
            t.SetUINT32(&MF_MT_AUDIO_NUM_CHANNELS, 2)?;
            t.SetUINT32(&MF_MT_AUDIO_BLOCK_ALIGNMENT, block)?;
            t.SetUINT32(&MF_MT_AUDIO_AVG_BYTES_PER_SECOND, per_second)?;
            Ok(t)
        };
        let audio = writer.AddStream(&sound(&MFAudioFormat_AAC, 1, 24000)?)?; // 192 kbit/s, the most this encoder does
        writer.SetInputMediaType(audio, &sound(&MFAudioFormat_PCM, 4, cap.sound.rate * 4)?, None)?;

        let mut pool = None;
        MFCreateVideoSampleAllocatorEx(&IMFVideoSampleAllocatorEx::IID, &mut pool as *mut _ as _)?;
        let pool: IMFVideoSampleAllocatorEx = pool.unwrap();
        pool.SetDirectXManager(&cap.manager)?;
        let mut how = None;
        MFCreateAttributes(&mut how, 2)?;
        let how = how.unwrap();
        how.SetUINT32(&MF_SA_D3D11_BINDFLAGS, (D3D11_BIND_RENDER_TARGET.0 | D3D11_BIND_SHADER_RESOURCE.0) as u32)?;
        how.SetUINT32(&MF_SA_D3D11_USAGE, D3D11_USAGE_DEFAULT.0 as u32)?;
        pool.InitializeSampleAllocatorEx(4, 60, &how, &raw)?;

        writer.BeginWriting()?;
        let wav = |name: &str| -> Result<Option<Wav>> { Ok(if kind == Kind::Full { None } else { Some(Wav::create(place.join(name), cap.sound.rate)?) }) };
        let mut tracks = vec![Track::new(wav("sound.wav")?)];
        if cap.mic.is_some() { tracks.push(Track::new(wav("voice.wav")?)); }
        let mix = (kind == Kind::Full && tracks.len() > 1).then(Default::default);
        Ok(Job { id, place, kind, from: now(), end: None, paused: None, crop, writer, video, audio, pool, rate: cap.sound.rate as i64, frames: 0, encoded: 0, tracks, mix })
    }

    /// Writes the current picture for every 1/60 s slot before `until`.
    unsafe fn fill(&mut self, cap: &Capture, until: i64) -> Result<()> {
        if self.paused.is_some() { return Ok(()); }
        while self.from + self.frames * SECOND / FPS < until {
            let sample = loop {
                match self.pool.AllocateSample() {
                    Ok(s) => break s,
                    Err(e) if e.code() == MF_E_SAMPLEALLOCATOR_EMPTY => std::thread::sleep(Duration::from_millis(1)),
                    Err(e) => return Err(e),
                }
            };
            let buffer = sample.GetBufferByIndex(0)?;
            let dxgi: IMFDXGIBuffer = buffer.cast()?;
            let mut texture: Option<ID3D11Texture2D> = None;
            dxgi.GetResource(&ID3D11Texture2D::IID, &mut texture as *mut _ as _)?;
            cap.context.CopySubresourceRegion(&texture.unwrap(), dxgi.GetSubresourceIndex()?, 0, 0, 0, &cap.current, 0, Some(&self.crop));
            buffer.SetCurrentLength(buffer.cast::<IMF2DBuffer>()?.GetContiguousLength()?)?;
            let at = self.frames * SECOND / FPS;
            sample.SetSampleTime(at)?;
            sample.SetSampleDuration((self.frames + 1) * SECOND / FPS - at)?;
            self.writer.WriteSample(self.video, &sample)?;
            self.frames += 1;
        }
        Ok(())
    }

    unsafe fn encode(&mut self, x: &[f32]) -> Result<()> {
        for part in x.chunks(9600) {
            let buffer = MFCreateMemoryBuffer(part.len() as u32 * 2)?;
            let mut p = std::ptr::null_mut();
            buffer.Lock(&mut p, None, None)?;
            for (o, v) in std::slice::from_raw_parts_mut(p as *mut i16, part.len()).iter_mut().zip(part) { *o = (v.clamp(-1.0, 1.0) * 32767.0).round() as i16; }
            buffer.Unlock()?;
            buffer.SetCurrentLength(part.len() as u32 * 2)?;
            let sample = MFCreateSample()?;
            sample.AddBuffer(&buffer)?;
            let n = part.len() as i64 / 2;
            sample.SetSampleTime(self.encoded * SECOND / self.rate)?;
            sample.SetSampleDuration(n * SECOND / self.rate)?;
            self.writer.WriteSample(self.audio, &sample)?;
            self.encoded += n;
        }
        Ok(())
    }

    unsafe fn put(&mut self, track: usize, x: &[f32]) -> Result<()> {
        let t = &mut self.tracks[track];
        if let Some(w) = &mut t.wav { w.add(x)?; }
        t.samples += x.len() as i64 / 2;
        let Some(mix) = &mut self.mix else { return if track == 0 { self.encode(x) } else { Ok(()) } };
        mix[track].extend(x);
        let n = mix[0].len().min(mix[1].len());
        let [a, b] = mix;
        let both: Vec<f32> = a.drain(..n).zip(b.drain(..n)).map(|(a, b)| soft(a + b)).collect();
        self.encode(&both)
    }

    /// Windows sends nothing while nothing plays, so gaps become silence.
    unsafe fn hush(&mut self, until: i64) -> Result<()> {
        for i in 0..self.tracks.len() { self.hush_one(i, until)?; }
        Ok(())
    }
    unsafe fn hush_one(&mut self, track: usize, until: i64) -> Result<()> {
        if self.paused.is_some() { return Ok(()); }
        let until = self.end.map_or(until, |e| until.min(e)); // a part that is ending gets nothing past its end
        let missing = (until - self.from) * self.rate / SECOND - self.tracks[track].samples;
        if missing > 0 { self.put(track, &vec![0.0; missing as usize * 2])?; }
        Ok(())
    }

    unsafe fn hear(&mut self, track: usize, at: i64, x: &[f32]) -> Result<()> {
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

    unsafe fn pause(&mut self, cap: &Capture, end: i64) -> Result<f64> {
        self.fill(cap, end)?;
        self.hush(end)?;
        self.end = None;
        self.paused = Some(end);
        Ok(self.frames as f64 / FPS as f64)
    }
    /// The time in between never happened: the next part starts right after the last one.
    unsafe fn resume(&mut self, cap: &Capture) {
        let Some(at) = self.paused.take() else { return };
        self.from += now() - at;
        for t in &mut self.tracks { t.part = t.samples; t.fresh = true; }
        if self.kind != Kind::Full {
            let r = *cap.region.lock().unwrap();
            let (w, h) = (self.crop.right - self.crop.left, self.crop.bottom - self.crop.top);
            let left = if self.kind == Kind::Wide { 0 } else { ((r.x * cap.width as f64).round().max(0.0) as u32).min(cap.width - w) };
            let top = ((r.y * cap.height as f64).round().max(0.0) as u32).min(cap.height - h);
            self.crop = D3D11_BOX { left, top, front: 0, right: left + w, bottom: top + h, back: 1 };
        }
    }

    unsafe fn finish(self) -> Result<f64> {
        self.writer.Finalize()?;
        for t in self.tracks { if let Some(w) = t.wav { w.finish()?; } }
        Ok(self.frames as f64 / FPS as f64)
    }
    unsafe fn discard(self) {
        let (place, full) = (self.place.clone(), self.kind == Kind::Full);
        let _ = self.finish();
        let _ = if full { std::fs::remove_file(place) } else { std::fs::remove_dir_all(place) };
    }
}

/* ---------- the capture itself ---------- */

struct Capture {
    context: ID3D11DeviceContext, manager: IMFDXGIDeviceManager,
    current: ID3D11Texture2D, staging: Option<(ID3D11Texture2D, u32, u32)>, device: ID3D11Device,
    width: u32, height: u32, item: GraphicsCaptureItem, frames: Direct3D11CaptureFramePool, session: GraphicsCaptureSession,
    sound: Sound, mic: Option<Sound>, region: Arc<Mutex<Region>>, live: Arc<Mutex<Live>>,
}

impl Capture {
    unsafe fn open(monitor: HMONITOR, region: Arc<Mutex<Region>>, live: Arc<Mutex<Live>>, mic: Option<String>) -> Result<Capture> {
        let (mut device, mut context) = (None, None);
        D3D11CreateDevice(None, D3D_DRIVER_TYPE_HARDWARE, HMODULE::default(), D3D11_CREATE_DEVICE_BGRA_SUPPORT | D3D11_CREATE_DEVICE_VIDEO_SUPPORT, None, D3D11_SDK_VERSION, Some(&mut device), None, Some(&mut context))?;
        let (device, context): (ID3D11Device, ID3D11DeviceContext) = (device.unwrap(), context.unwrap());
        let _ = context.cast::<ID3D11Multithread>()?.SetMultithreadProtected(true);
        let (mut token, mut manager) = (0, None);
        MFCreateDXGIDeviceManager(&mut token, &mut manager)?;
        let manager = manager.unwrap();
        manager.ResetDevice(&device, token)?;

        let item: GraphicsCaptureItem = factory::<GraphicsCaptureItem, IGraphicsCaptureItemInterop>()?.CreateForMonitor(monitor)?;
        let size = item.Size()?;
        let rt: IDirect3DDevice = CreateDirect3D11DeviceFromDXGIDevice(&device.cast::<IDXGIDevice>()?)?.cast()?;
        let frames = Direct3D11CaptureFramePool::CreateFreeThreaded(&rt, DirectXPixelFormat::B8G8R8A8UIntNormalized, 3, size)?;
        let session = frames.CreateCaptureSession(&item)?;
        // Ask for no yellow border around the screen (Windows 11; older versions keep it).
        if let Ok(AppCapabilityAccessStatus::Allowed) = GraphicsCaptureAccess::RequestAccessAsync(GraphicsCaptureAccessKind::Borderless).and_then(|a| a.join()) { let _ = session.SetIsBorderRequired(false); }
        session.StartCapture()?;

        let (width, height) = (size.Width as u32, size.Height as u32);
        let current = Self::texture(&device, width, height, D3D11_USAGE_DEFAULT, 0)?;
        let sound = Sound::system()?;
        let mic = match mic {
            Some(id) => Some(Sound::microphone(&id, sound.rate).map_err(|e| windows::core::Error::new(e.code(), format!("The microphone could not be opened ({}). Pick another one, or allow microphone access in Windows Settings > Privacy.", e.message())))?),
            None => None,
        };
        live.lock().unwrap().info = format!("{width}x{height}; {}", sound.info);
        Ok(Capture { context, manager, current, staging: None, device, width, height, item, frames, session, sound, mic, region, live })
    }

    unsafe fn texture(device: &ID3D11Device, w: u32, h: u32, usage: D3D11_USAGE, cpu: u32) -> Result<ID3D11Texture2D> {
        let d = D3D11_TEXTURE2D_DESC { Width: w, Height: h, MipLevels: 1, ArraySize: 1, Format: DXGI_FORMAT_B8G8R8A8_UNORM, SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 }, Usage: usage, BindFlags: 0, CPUAccessFlags: cpu, MiscFlags: 0 };
        let mut t = None;
        device.CreateTexture2D(&d, None, Some(&mut t))?;
        Ok(t.unwrap())
    }

    fn crop(&self, r: Region) -> D3D11_BOX {
        let even = |v: f64, max: u32| (v.max(2.0) as u32).min(max) & !1;
        let (w, h) = (even(r.w * self.width as f64, self.width), even(r.h * self.height as f64, self.height));
        let left = ((r.x * self.width as f64).round().max(0.0) as u32).min(self.width - w);
        let top = ((r.y * self.height as f64).round().max(0.0) as u32).min(self.height - h);
        D3D11_BOX { left, top, front: 0, right: left + w, bottom: top + h, back: 1 }
    }

    unsafe fn preview(&mut self) -> Result<()> {
        let full = self.live.lock().unwrap().full;
        let b = self.crop(if full { Region { x: 0.0, y: 0.0, w: 1.0, h: 1.0 } } else { *self.region.lock().unwrap() });
        let (pw, ph) = if full { (320, (320 * self.height / self.width) as usize & !1) } else { (180, 320) };
        let (w, h) = (b.right - b.left, b.bottom - b.top);
        if !matches!(self.staging, Some((_, a, c)) if a == w && c == h) {
            self.staging = Some((Self::texture(&self.device, w, h, D3D11_USAGE_STAGING, D3D11_CPU_ACCESS_READ.0 as u32)?, w, h));
        }
        let t = &self.staging.as_ref().unwrap().0;
        self.context.CopySubresourceRegion(t, 0, 0, 0, 0, &self.current, 0, Some(&b));
        let mut m = D3D11_MAPPED_SUBRESOURCE::default();
        self.context.Map(t, 0, D3D11_MAP_READ, 0, Some(&mut m))?;
        let mut out = Vec::with_capacity(pw * ph * 4);
        for y in 0..ph {
            let row = (m.pData as *const u8).add(y * h as usize / ph * m.RowPitch as usize);
            for x in 0..pw {
                let p = row.add((x * w as usize / pw).min(w as usize - 2) * 4);
                let mix = |c: usize| ((*p.add(c) as u16 + *p.add(c + 4 * (w as usize > pw) as usize) as u16) / 2) as u8;
                out.extend_from_slice(&[mix(2), mix(1), mix(0), 255]);
            }
        }
        self.context.Unmap(t, 0);
        let mut live = self.live.lock().unwrap();
        live.pixels = out;
        live.size = (pw as u32, ph as u32);
        live.wanted = false;
        Ok(())
    }

    /// Everything that is waiting, for every recording.
    unsafe fn listen(&mut self, jobs: &mut [Job], peaks: &mut [VecDeque<(i64, f32)>; 2]) -> Result<()> {
        let mut heard = vec![(0, self.sound.read()?)];
        // A microphone that gets unplugged leaves silence, not a lost recording.
        match self.mic.as_ref().map(|m| m.read()) { Some(Ok(v)) => heard.push((1, v)), Some(Err(_)) => self.mic = None, None => {} }
        for (track, packets) in heard {
            for (at, x) in packets {
                for j in jobs.iter_mut() { j.hear(track, at, &x)?; }
                peaks[track].push_back((at, x.iter().fold(0.0, |m, v| m.max(v.abs()))));
            }
        }
        Ok(())
    }

    /// Ends a part 50 ms from now: Windows hands over sound a little ahead of time, so an end right now would
    /// come too late to cut and fade it.
    unsafe fn wind_down(&mut self, jobs: &mut [Job], i: usize, peaks: &mut [VecDeque<(i64, f32)>; 2]) -> Result<f64> {
        let end = now() + SECOND / 20;
        jobs[i].end = Some(end);
        while now() < end + SECOND / 25 { self.listen(jobs, peaks)?; std::thread::sleep(Duration::from_millis(5)); }
        self.listen(jobs, peaks)?;
        jobs[i].pause(self, end)
    }

    unsafe fn run(&mut self, rx: Receiver<Cmd>) -> Result<()> {
        let mut jobs: Vec<Job> = vec![];
        let end = self.cycle(rx, &mut jobs);
        // A long recording is worth keeping whatever ended the capture.
        for j in jobs { if j.kind == Kind::Full { let _ = j.finish(); } else { j.discard(); } }
        end
    }

    unsafe fn cycle(&mut self, rx: Receiver<Cmd>, jobs: &mut Vec<Job>) -> Result<()> {
        let mut peaks: [VecDeque<(i64, f32)>; 2] = Default::default();
        let mut shown: Option<Region> = None; // what the last preview showed; None when the picture has changed since
        let closed = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let flag = closed.clone();
        self.item.Closed(&TypedEventHandler::new(move |_, _| { flag.store(true, std::sync::atomic::Ordering::Relaxed); Ok(()) }))?;
        loop {
            if closed.load(std::sync::atomic::Ordering::Relaxed) { return Err(windows::core::Error::new(MF_E_NOT_AVAILABLE, "The display went away.")); }
            // Pictures: until a new one arrives, every slot shows the one before it.
            while let Ok(frame) = self.frames.TryGetNextFrame() {
                let at = frame.SystemRelativeTime()?.Duration;
                for j in jobs.iter_mut() { j.fill(self, at)?; }
                let texture: ID3D11Texture2D = frame.Surface()?.cast::<IDirect3DDxgiInterfaceAccess>()?.GetInterface()?;
                self.context.CopySubresourceRegion(&self.current, 0, 0, 0, 0, &texture, 0, None);
                let _ = frame.Close();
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
                    let _ = reply.send(Job::start(self, id, place, kind).map(|j| jobs.push(j)).map_err(|e| e.message()));
                }
                Ok(Cmd::Pause { id, reply }) => if let Some(i) = jobs.iter().position(|j| j.id == id) {
                    if jobs[i].paused.is_some() { let _ = reply.send(Ok(jobs[i].frames as f64 / FPS as f64)); continue; }
                    let _ = reply.send(self.wind_down(jobs, i, &mut peaks).map_err(|e| e.message()));
                },
                Ok(Cmd::Resume { id, reply }) => if let Some(i) = jobs.iter().position(|j| j.id == id) {
                    jobs[i].resume(self);
                    let _ = reply.send(Ok(()));
                },
                Ok(Cmd::Stop { id, reply }) => if let Some(i) = jobs.iter().position(|j| j.id == id) {
                    if jobs[i].paused.is_none() { self.wind_down(jobs, i, &mut peaks)?; }
                    let _ = reply.send(jobs.remove(i).finish().map_err(|e| e.message()));
                },
                Ok(Cmd::Cancel(id)) => if let Some(i) = jobs.iter().position(|j| j.id == id) { jobs.remove(i).discard(); },
                Ok(Cmd::Quit) | Err(TryRecvError::Disconnected) => return Ok(()),
                // Nothing is written while idle, so there is no need to look as often.
                Err(TryRecvError::Empty) => std::thread::sleep(Duration::from_millis(if jobs.iter().any(|j| j.paused.is_none()) { 2 } else { 10 })),
            }
        }
    }
}
impl Drop for Capture { fn drop(&mut self) { let _ = self.session.Close(); let _ = self.frames.Close(); } }

