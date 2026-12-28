//! Records one display with Windows Graphics Capture and the system sound with WASAPI loopback.
//! Both streams are stamped by the same clock (QPC, 100 ns units), which is what keeps them in sync.
//! Each job writes clip.mp4 (H.264 + AAC) and sound.wav (32-bit float, exactly what Windows played).
use std::collections::VecDeque;
use std::fs::File;
use std::io::{BufWriter, Seek, SeekFrom, Write};
use std::path::PathBuf;
use std::sync::mpsc::{channel, Receiver, Sender, TryRecvError};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use windows::core::{factory, Interface, Result, HSTRING};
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
pub const PREVIEW: (usize, usize) = (180, 320);

/// Fractions of the display, as the page uses them.
#[derive(Clone, Copy, Debug, Default)]
pub struct Region { pub x: f64, pub y: f64, pub w: f64, pub h: f64 }

pub enum Cmd {
    Start { id: u64, dir: PathBuf, wide: bool, reply: Sender<std::result::Result<(), String>> },
    Stop { id: u64, reply: Sender<std::result::Result<f64, String>> },
    Cancel(u64),
    Quit,
}

#[derive(Default)]
pub struct Live { pub pixels: Vec<u8>, pub peak: f32, pub wanted: bool, pub info: String, pub ended: Option<String> }

pub struct Engine { pub tx: Sender<Cmd>, pub live: Arc<Mutex<Live>>, thread: Option<std::thread::JoinHandle<()>> }

impl Engine {
    pub fn open(monitor: isize, region: Arc<Mutex<Region>>) -> std::result::Result<Engine, String> {
        let (tx, rx) = channel();
        let (ready, opened) = channel();
        let live = Arc::new(Mutex::new(Live::default()));
        let shared = live.clone();
        let thread = std::thread::spawn(move || unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            let _ = MFStartup(MF_VERSION, MFSTARTUP_FULL);
            timeBeginPeriod(1);
            let end = match Capture::open(HMONITOR(monitor as _), region, shared.clone()) {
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

/* ---------- system sound ---------- */

struct Sound { client: IAudioClient, capture: IAudioCaptureClient, rate: u32, info: String }

impl Sound {
    unsafe fn open() -> Result<Sound> {
        let devices: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
        let client: IAudioClient = devices.GetDefaultAudioEndpoint(eRender, eConsole)?.Activate(CLSCTX_ALL, None)?;
        let mix = client.GetMixFormat()?;
        let (rate, channels, bits) = ((*mix).nSamplesPerSec, (*mix).nChannels, (*mix).wBitsPerSample);
        CoTaskMemFree(Some(mix as _));
        // Same rate as the device, so Windows does not resample. AAC only takes 44.1 or 48 kHz.
        let out = if rate == 44100 { 44100 } else { 48000 };
        let want = WAVEFORMATEX { wFormatTag: 3, nChannels: 2, nSamplesPerSec: out, nAvgBytesPerSec: out * 8, nBlockAlign: 8, wBitsPerSample: 32, cbSize: 0 };
        let flags = AUDCLNT_STREAMFLAGS_LOOPBACK | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY;
        client.Initialize(AUDCLNT_SHAREMODE_SHARED, flags, 2 * SECOND, 0, &want, None)?;
        let capture = client.GetService()?;
        client.Start()?;
        Ok(Sound { client, capture, rate: out, info: format!("device {rate} Hz, {channels} ch, {bits} bit; recorded {out} Hz, 2 ch, 32 bit float") })
    }
    /// Every waiting packet as (time of its first sample, interleaved stereo).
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
        Ok(out)
    }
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

struct Job {
    id: u64, dir: PathBuf, from: i64, crop: D3D11_BOX,
    writer: IMFSinkWriter, video: u32, audio: u32, pool: IMFVideoSampleAllocatorEx,
    wav: Wav, rate: i64, frames: i64, samples: i64,
}

fn pair(a: u32, b: u32) -> u64 { ((a as u64) << 32) | b as u64 }

impl Job {
    unsafe fn start(cap: &Capture, id: u64, dir: PathBuf, wide: bool) -> Result<Job> {
        std::fs::create_dir_all(&dir)?;
        let mut r = *cap.region.lock().unwrap();
        if wide { r.x = 0.0; r.w = 1.0; }
        let crop = cap.crop(r);
        let (w, h) = (crop.right - crop.left, crop.bottom - crop.top);

        let mut attrs = None;
        MFCreateAttributes(&mut attrs, 4)?;
        let attrs = attrs.unwrap();
        attrs.SetUnknown(&MF_SINK_WRITER_D3D_MANAGER, &cap.manager)?;
        attrs.SetUINT32(&MF_READWRITE_ENABLE_HARDWARE_TRANSFORMS, 1)?;
        attrs.SetUINT32(&MF_SINK_WRITER_DISABLE_THROTTLING, 1)?;
        let writer = MFCreateSinkWriterFromURL(&HSTRING::from(dir.join("clip.mp4").as_path()), None, &attrs)?;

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
        out.SetUINT32(&MF_MT_AVG_BITRATE, if wide { 28_000_000 } else { 16_000_000 })?;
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
        let wav = Wav::create(dir.join("sound.wav"), cap.sound.rate)?;
        Ok(Job { id, dir, from: now(), crop, writer, video, audio, pool, wav, rate: cap.sound.rate as i64, frames: 0, samples: 0 })
    }

    /// Writes the current picture for every 1/60 s slot before `until`.
    unsafe fn fill(&mut self, cap: &Capture, until: i64) -> Result<()> {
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

    unsafe fn write_sound(&mut self, x: &[f32]) -> Result<()> {
        for part in x.chunks(9600) {
            self.wav.add(part)?;
            let buffer = MFCreateMemoryBuffer(part.len() as u32 * 2)?;
            let mut p = std::ptr::null_mut();
            buffer.Lock(&mut p, None, None)?;
            for (o, v) in std::slice::from_raw_parts_mut(p as *mut i16, part.len()).iter_mut().zip(part) { *o = (v.clamp(-1.0, 1.0) * 32767.0).round() as i16; }
            buffer.Unlock()?;
            buffer.SetCurrentLength(part.len() as u32 * 2)?;
            let sample = MFCreateSample()?;
            sample.AddBuffer(&buffer)?;
            let n = part.len() as i64 / 2;
            sample.SetSampleTime(self.samples * SECOND / self.rate)?;
            sample.SetSampleDuration(n * SECOND / self.rate)?;
            self.writer.WriteSample(self.audio, &sample)?;
            self.samples += n;
        }
        Ok(())
    }

    /// Windows sends nothing while nothing plays, so gaps become silence.
    unsafe fn hush(&mut self, until: i64) -> Result<()> {
        let missing = (until - self.from) * self.rate / SECOND - self.samples;
        if missing > 0 { self.write_sound(&vec![0.0; missing as usize * 2])?; }
        Ok(())
    }

    unsafe fn hear(&mut self, at: i64, x: &[f32]) -> Result<()> {
        let first = (at - self.from) * self.rate / SECOND;
        let off = first - self.samples;
        let slack = self.rate * 3 / 100;
        if off > slack || (self.samples == 0 && off > 0) { self.hush(at)?; }
        let skip = if off < -slack || self.samples == 0 { (-off).max(0) as usize * 2 } else { 0 };
        if skip < x.len() { self.write_sound(&x[skip..])?; }
        Ok(())
    }

    unsafe fn finish(self) -> Result<f64> {
        self.writer.Finalize()?;
        self.wav.finish()?;
        Ok(self.frames as f64 / FPS as f64)
    }
}

/* ---------- the capture itself ---------- */

struct Capture {
    context: ID3D11DeviceContext, manager: IMFDXGIDeviceManager,
    current: ID3D11Texture2D, staging: Option<(ID3D11Texture2D, u32, u32)>, device: ID3D11Device,
    width: u32, height: u32, item: GraphicsCaptureItem, frames: Direct3D11CaptureFramePool, session: GraphicsCaptureSession,
    sound: Sound, region: Arc<Mutex<Region>>, live: Arc<Mutex<Live>>,
}

impl Capture {
    unsafe fn open(monitor: HMONITOR, region: Arc<Mutex<Region>>, live: Arc<Mutex<Live>>) -> Result<Capture> {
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
        let sound = Sound::open()?;
        live.lock().unwrap().info = format!("{width}x{height}; {}", sound.info);
        Ok(Capture { context, manager, current, staging: None, device, width, height, item, frames, session, sound, region, live })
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
        let b = self.crop(*self.region.lock().unwrap());
        let (w, h) = (b.right - b.left, b.bottom - b.top);
        if !matches!(self.staging, Some((_, a, c)) if a == w && c == h) {
            self.staging = Some((Self::texture(&self.device, w, h, D3D11_USAGE_STAGING, D3D11_CPU_ACCESS_READ.0 as u32)?, w, h));
        }
        let t = &self.staging.as_ref().unwrap().0;
        self.context.CopySubresourceRegion(t, 0, 0, 0, 0, &self.current, 0, Some(&b));
        let mut m = D3D11_MAPPED_SUBRESOURCE::default();
        self.context.Map(t, 0, D3D11_MAP_READ, 0, Some(&mut m))?;
        let mut out = Vec::with_capacity(PREVIEW.0 * PREVIEW.1 * 4);
        for y in 0..PREVIEW.1 {
            let row = (m.pData as *const u8).add(y * h as usize / PREVIEW.1 * m.RowPitch as usize);
            for x in 0..PREVIEW.0 {
                let p = row.add((x * w as usize / PREVIEW.0).min(w as usize - 2) * 4);
                let mix = |c: usize| ((*p.add(c) as u16 + *p.add(c + 4 * (w > 180) as usize) as u16) / 2) as u8;
                out.extend_from_slice(&[mix(2), mix(1), mix(0), 255]);
            }
        }
        self.context.Unmap(t, 0);
        let mut live = self.live.lock().unwrap();
        live.pixels = out;
        live.wanted = false;
        Ok(())
    }

    unsafe fn run(&mut self, rx: Receiver<Cmd>) -> Result<()> {
        let mut jobs: Vec<Job> = vec![];
        let mut peaks: VecDeque<(i64, f32)> = VecDeque::new();
        let closed = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let flag = closed.clone();
        self.item.Closed(&TypedEventHandler::new(move |_, _| { flag.store(true, std::sync::atomic::Ordering::Relaxed); Ok(()) }))?;
        loop {
            if closed.load(std::sync::atomic::Ordering::Relaxed) { return Err(windows::core::Error::new(MF_E_NOT_AVAILABLE, "The display went away.")); }
            // Pictures: until a new one arrives, every slot shows the one before it.
            while let Ok(frame) = self.frames.TryGetNextFrame() {
                let at = frame.SystemRelativeTime()?.Duration;
                for j in &mut jobs { j.fill(self, at)?; }
                let texture: ID3D11Texture2D = frame.Surface()?.cast::<IDirect3DDxgiInterfaceAccess>()?.GetInterface()?;
                self.context.CopySubresourceRegion(&self.current, 0, 0, 0, 0, &texture, 0, None);
                let _ = frame.Close();
            }
            for (at, x) in self.sound.read()? {
                for j in &mut jobs { j.hear(at, &x)?; }
                peaks.push_back((at, x.iter().fold(0.0, |m, v| m.max(v.abs()))));
            }
            let t = now();
            for j in &mut jobs { j.fill(self, t - LATE)?; j.hush(t - LATE)?; }
            while peaks.front().is_some_and(|p| p.0 < t - SECOND / 10) { peaks.pop_front(); }
            let wanted = { let mut l = self.live.lock().unwrap(); l.peak = peaks.iter().fold(0.0, |m, p| m.max(p.1)); l.wanted };
            if wanted { self.preview()?; }

            match rx.try_recv() {
                Ok(Cmd::Start { id, dir, wide, reply }) => {
                    let _ = reply.send(Job::start(self, id, dir, wide).map(|j| jobs.push(j)).map_err(|e| e.message()));
                }
                Ok(Cmd::Stop { id, reply }) => if let Some(i) = jobs.iter().position(|j| j.id == id) {
                    // Let sound that is still in Windows' buffer arrive first.
                    let mut j = jobs.remove(i);
                    let end = now();
                    std::thread::sleep(Duration::from_millis(40));
                    let done = (|| {
                        for (at, x) in self.sound.read()? { if at < end { j.hear(at, &x)?; } for o in &mut jobs { o.hear(at, &x)?; } }
                        j.fill(self, end)?;
                        j.hush(end)?;
                        j.finish()
                    })();
                    let _ = reply.send(done.map_err(|e| e.message()));
                },
                Ok(Cmd::Cancel(id)) => if let Some(i) = jobs.iter().position(|j| j.id == id) {
                    let j = jobs.remove(i);
                    let dir = j.dir.clone();
                    let _ = j.finish();
                    let _ = std::fs::remove_dir_all(dir);
                },
                Ok(Cmd::Quit) | Err(TryRecvError::Disconnected) => {
                    for j in jobs.drain(..) { let dir = j.dir.clone(); let _ = j.finish(); let _ = std::fs::remove_dir_all(dir); }
                    return Ok(());
                }
                Err(TryRecvError::Empty) => std::thread::sleep(Duration::from_millis(2)),
            }
        }
    }
}
impl Drop for Capture { fn drop(&mut self) { let _ = self.session.Close(); let _ = self.frames.Close(); } }

