//! Windows: the screen with Windows Graphics Capture, sound with WASAPI, files with Media Foundation.
//! Pictures and sound are stamped by the same clock (QPC, 100 ns units).
use std::collections::VecDeque;
use std::net::Ipv4Addr;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering::Relaxed};
use std::sync::Arc;
use std::time::Duration;

use super::{Crop, FPS, SECOND};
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
use windows::Win32::Media::Audio::*;
use windows::Win32::Media::MediaFoundation::*;
use windows::Win32::Foundation::POINT;
use windows::Win32::Graphics::Gdi::{HMONITOR, MonitorFromPoint, MONITOR_DEFAULTTONEAREST};
use windows::Win32::UI::Shell::{FileOpenDialog, IFileOpenDialog, IShellItem, SHCreateItemFromParsingName, FOS_FORCEFILESYSTEM, FOS_PICKFOLDERS, SIGDN_FILESYSPATH};
use windows::core::PCWSTR;
use windows::Win32::Media::{timeBeginPeriod, timeEndPeriod};
use windows::Win32::System::SystemInformation::GetLocalTime;
use windows::Win32::System::Com::*;
use windows::Win32::System::Performance::{QueryPerformanceCounter, QueryPerformanceFrequency};
use windows::Win32::System::WinRT::Direct3D11::{CreateDirect3D11DeviceFromDXGIDevice, IDirect3DDxgiInterfaceAccess};
use windows::Win32::System::WinRT::Graphics::Capture::IGraphicsCaptureItemInterop;

use windows::Win32::NetworkManagement::IpHelper::{GetAdaptersAddresses, GAA_FLAG_INCLUDE_GATEWAYS, IP_ADAPTER_ADDRESSES_LH};
use windows::Win32::NetworkManagement::Ndis::IfOperStatusUp;
use windows::Win32::Networking::WinSock::{AF_INET, SOCKADDR_IN};
use windows::Win32::Security::Cryptography::{BCryptGenRandom, BCRYPT_USE_SYSTEM_PREFERRED_RNG};

type Res<T> = std::result::Result<T, String>;
fn say(e: windows::core::Error) -> String { e.message() }

/// What a recording thread needs while it runs.
pub struct Thread;
impl Thread {
    pub fn enter() -> Thread { unsafe { let _ = CoInitializeEx(None, COINIT_MULTITHREADED); let _ = MFStartup(MF_VERSION, MFSTARTUP_FULL); timeBeginPeriod(1); } Thread }
}
impl Drop for Thread { fn drop(&mut self) { unsafe { timeEndPeriod(1); let _ = MFShutdown(); CoUninitialize(); } } }

pub fn now() -> i64 {
    unsafe {
        let (mut c, mut f) = (0, 0);
        let _ = QueryPerformanceCounter(&mut c);
        let _ = QueryPerformanceFrequency(&mut f);
        (c as i128 * SECOND as i128 / f as i128) as i64
    }
}
/// The local time as year, month, day, hour, minute, second.
pub fn clock() -> [u32; 6] {
    let t = unsafe { GetLocalTime() };
    [t.wYear, t.wMonth, t.wDay, t.wHour, t.wMinute, t.wSecond].map(u32::from)
}
pub fn show(file: &Path) -> std::io::Result<()> {
    use std::os::windows::process::CommandExt;
    std::process::Command::new("explorer").raw_arg(format!("/select,\"{}\"", file.display())).spawn().map(|_| ())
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
impl Drop for Sound { fn drop(&mut self) { unsafe { let _ = self.client.Stop(); } } }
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

/* ---------- the file ---------- */

fn pair(a: u32, b: u32) -> u64 { ((a as u64) << 32) | b as u64 }
fn area(c: Crop) -> D3D11_BOX { D3D11_BOX { left: c.x, top: c.y, front: 0, right: c.x + c.w, bottom: c.y + c.h, back: 1 } }

pub struct Film { writer: IMFSinkWriter, video: u32, audio: u32, pool: IMFVideoSampleAllocatorEx, rate: i64 }

impl Film {
    pub fn create(cap: &Screen, file: &Path, w: u32, h: u32, bitrate: u32) -> Res<Film> { unsafe { Self::make(cap, file, w, h, bitrate) }.map_err(say) }
    unsafe fn make(cap: &Screen, file: &Path, w: u32, h: u32, bitrate: u32) -> Result<Film> {
        let mut attrs = None;
        MFCreateAttributes(&mut attrs, 4)?;
        let attrs = attrs.unwrap();
        attrs.SetUnknown(&MF_SINK_WRITER_D3D_MANAGER, &cap.manager)?;
        attrs.SetUINT32(&MF_READWRITE_ENABLE_HARDWARE_TRANSFORMS, 1)?;
        attrs.SetUINT32(&MF_SINK_WRITER_DISABLE_THROTTLING, 1)?;
        let writer = MFCreateSinkWriterFromURL(&HSTRING::from(file), None, &attrs)?;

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
        out.SetUINT32(&MF_MT_AVG_BITRATE, bitrate)?;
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
            t.SetUINT32(&MF_MT_AUDIO_SAMPLES_PER_SECOND, cap.rate)?;
            t.SetUINT32(&MF_MT_AUDIO_NUM_CHANNELS, 2)?;
            t.SetUINT32(&MF_MT_AUDIO_BLOCK_ALIGNMENT, block)?;
            t.SetUINT32(&MF_MT_AUDIO_AVG_BYTES_PER_SECOND, per_second)?;
            Ok(t)
        };
        let audio = writer.AddStream(&sound(&MFAudioFormat_AAC, 1, 24000)?)?; // 192 kbit/s, the most this encoder does
        writer.SetInputMediaType(audio, &sound(&MFAudioFormat_PCM, 4, cap.rate * 4)?, None)?;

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
        Ok(Film { writer, video, audio, pool, rate: cap.rate as i64 })
    }

    /// The current picture as frame `n`.
    pub fn picture(&mut self, cap: &Screen, crop: Crop, n: i64) -> Res<()> { unsafe { self.add_picture(cap, crop, n) }.map_err(say) }
    unsafe fn add_picture(&mut self, cap: &Screen, crop: Crop, n: i64) -> Result<()> {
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
        cap.context.CopySubresourceRegion(&texture.unwrap(), dxgi.GetSubresourceIndex()?, 0, 0, 0, &cap.current, 0, Some(&area(crop)));
        buffer.SetCurrentLength(buffer.cast::<IMF2DBuffer>()?.GetContiguousLength()?)?;
        let at = n * SECOND / FPS;
        sample.SetSampleTime(at)?;
        sample.SetSampleDuration((n + 1) * SECOND / FPS - at)?;
        self.writer.WriteSample(self.video, &sample)
    }

    /// Interleaved stereo that starts `at` samples into the recording.
    pub fn sound(&mut self, x: &[f32], at: i64) -> Res<()> { unsafe { self.add_sound(x, at) }.map_err(say) }
    unsafe fn add_sound(&mut self, x: &[f32], at: i64) -> Result<()> {
        let buffer = MFCreateMemoryBuffer(x.len() as u32 * 2)?;
        let mut p = std::ptr::null_mut();
        buffer.Lock(&mut p, None, None)?;
        for (o, v) in std::slice::from_raw_parts_mut(p as *mut i16, x.len()).iter_mut().zip(x) { *o = (v.clamp(-1.0, 1.0) * 32767.0).round() as i16; }
        buffer.Unlock()?;
        buffer.SetCurrentLength(x.len() as u32 * 2)?;
        let sample = MFCreateSample()?;
        sample.AddBuffer(&buffer)?;
        sample.SetSampleTime(at * SECOND / self.rate)?;
        sample.SetSampleDuration(x.len() as i64 / 2 * SECOND / self.rate)?;
        self.writer.WriteSample(self.audio, &sample)
    }

    pub fn finish(self) -> Res<()> { unsafe { self.writer.Finalize() }.map_err(say) }
}

/* ---------- the screen ---------- */

pub struct Screen {
    pub width: u32, pub height: u32, pub rate: u32, pub info: String,
    context: ID3D11DeviceContext, manager: IMFDXGIDeviceManager, device: ID3D11Device,
    current: ID3D11Texture2D, staging: Option<(ID3D11Texture2D, u32, u32)>,
    frames: Direct3D11CaptureFramePool, session: GraphicsCaptureSession, _item: GraphicsCaptureItem,
    waiting: VecDeque<Direct3D11CaptureFrame>, gone: Arc<AtomicBool>,
    sound: Sound, mic: Option<Sound>,
}

impl Screen {
    /// The display whose top left corner is at (x, y).
    pub fn open(x: i32, y: i32, _scale: f64, mic: Option<String>) -> Res<Screen> {
        unsafe { Self::start(MonitorFromPoint(POINT { x: x + 1, y: y + 1 }, MONITOR_DEFAULTTONEAREST), mic) }.map_err(say)
    }
    unsafe fn start(monitor: HMONITOR, mic: Option<String>) -> Result<Screen> {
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
        let rate = sound.rate;
        let mic = match mic {
            Some(id) => Some(Sound::microphone(&id, sound.rate).map_err(|e| windows::core::Error::new(e.code(), format!("The microphone could not be opened ({}). Pick another one, or allow microphone access in Windows Settings > Privacy.", e.message())))?),
            None => None,
        };
        let gone = Arc::new(AtomicBool::new(false));
        let flag = gone.clone();
        item.Closed(&TypedEventHandler::new(move |_, _| { flag.store(true, Relaxed); Ok(()) }))?;
        let info = format!("{width}x{height}; {}", sound.info);
        Ok(Screen { width, height, rate, info, context, manager, device, current, staging: None, frames, session, _item: item, waiting: VecDeque::new(), gone, sound, mic })
    }

    unsafe fn texture(device: &ID3D11Device, w: u32, h: u32, usage: D3D11_USAGE, cpu: u32) -> Result<ID3D11Texture2D> {
        let d = D3D11_TEXTURE2D_DESC { Width: w, Height: h, MipLevels: 1, ArraySize: 1, Format: DXGI_FORMAT_B8G8R8A8_UNORM, SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 }, Usage: usage, BindFlags: 0, CPUAccessFlags: cpu, MiscFlags: 0 };
        let mut t = None;
        device.CreateTexture2D(&d, None, Some(&mut t))?;
        Ok(t.unwrap())
    }

    /// Why the capture ended, if it did.
    pub fn ended(&self) -> Option<String> { self.gone.load(Relaxed).then(|| "The display went away.".into()) }

    /// When the next waiting picture was shown.
    pub fn next(&mut self) -> Res<Option<i64>> {
        if self.waiting.is_empty() { if let Ok(f) = self.frames.TryGetNextFrame() { self.waiting.push_back(f); } }
        self.waiting.front().map(|f| f.SystemRelativeTime().map(|t| t.Duration)).transpose().map_err(say)
    }
    /// Makes that picture the current one.
    pub fn take(&mut self) -> Res<()> {
        let Some(frame) = self.waiting.pop_front() else { return Ok(()) };
        unsafe {
            let texture: ID3D11Texture2D = (|| frame.Surface()?.cast::<IDirect3DDxgiInterfaceAccess>()?.GetInterface())().map_err(say)?;
            self.context.CopySubresourceRegion(&self.current, 0, 0, 0, 0, &texture, 0, None);
        }
        let _ = frame.Close();
        Ok(())
    }

    pub fn sound(&mut self) -> Res<Vec<(i64, Vec<f32>)>> { unsafe { self.sound.read() }.map_err(say) }
    pub fn has_mic(&self) -> bool { self.mic.is_some() }
    /// A microphone that gets unplugged leaves silence, not a lost recording.
    pub fn mic(&mut self) -> Vec<(i64, Vec<f32>)> {
        match self.mic.as_ref().map(|m| unsafe { m.read() }) { Some(Ok(v)) => v, Some(Err(_)) => { self.mic = None; vec![] } None => vec![] }
    }

    /// Part of the current picture, scaled to pw x ph, as RGBA.
    pub fn look(&mut self, c: Crop, pw: usize, ph: usize) -> Res<Vec<u8>> { unsafe { self.shrink(c, pw, ph) }.map_err(say) }
    unsafe fn shrink(&mut self, c: Crop, pw: usize, ph: usize) -> Result<Vec<u8>> {
        let (w, h) = (c.w, c.h);
        if !matches!(self.staging, Some((_, a, c)) if a == w && c == h) {
            self.staging = Some((Self::texture(&self.device, w, h, D3D11_USAGE_STAGING, D3D11_CPU_ACCESS_READ.0 as u32)?, w, h));
        }
        let t = &self.staging.as_ref().unwrap().0;
        self.context.CopySubresourceRegion(t, 0, 0, 0, 0, &self.current, 0, Some(&area(c)));
        let mut m = D3D11_MAPPED_SUBRESOURCE::default();
        self.context.Map(t, 0, D3D11_MAP_READ, 0, Some(&mut m))?;
        let out = super::shrink(m.pData as *const u8, m.RowPitch as usize, w as usize, h as usize, pw, ph);
        self.context.Unmap(t, 0);
        Ok(out)
    }
}
impl Drop for Screen { fn drop(&mut self) { let _ = self.session.Close(); let _ = self.frames.Close(); } }

/* ---------- network ---------- */

pub fn random(out: &mut [u8]) -> Res<()> { unsafe { BCryptGenRandom(None, out, BCRYPT_USE_SYSTEM_PREFERRED_RNG) }.ok().map_err(say) }

/// Wi-Fi and Ethernet addresses that lead to a router. VPN adapters are neither kind, or have no router.
pub fn addresses() -> Vec<(String, Ipv4Addr)> {
    let mut found: Vec<(bool, String, Ipv4Addr)> = vec![];
    unsafe {
        let mut size = 32 * 1024u32;
        let mut buffer = vec![0u64; size as usize / 8];
        for _ in 0..3 {
            let first = buffer.as_mut_ptr() as *mut IP_ADAPTER_ADDRESSES_LH;
            match GetAdaptersAddresses(AF_INET.0 as u32, GAA_FLAG_INCLUDE_GATEWAYS, None, Some(first), &mut size) {
                0 => {
                    let mut p = first as *const IP_ADAPTER_ADDRESSES_LH;
                    while let Some(a) = p.as_ref() {
                        let mut u = a.FirstUnicastAddress;
                        while let Some(x) = u.as_ref() {
                            if a.OperStatus == IfOperStatusUp && matches!(a.IfType, 6 | 71) && !a.FirstGatewayAddress.is_null() {
                                let ip = Ipv4Addr::from((*(x.Address.lpSockaddr as *const SOCKADDR_IN)).sin_addr.S_un.S_addr.to_ne_bytes());
                                if !ip.is_link_local() { found.push((a.IfType != 71, a.FriendlyName.to_string().unwrap_or_default(), ip)); }
                            }
                            u = x.Next;
                        }
                        p = a.Next;
                    }
                    break;
                }
                111 => buffer = vec![0; size as usize / 8 + 1], // the list did not fit
                _ => break,
            }
        }
    }
    found.sort();
    found.into_iter().map(|(_, name, ip)| (name, ip)).collect()
}

/// Asks for a folder with the system's own dialog.
pub fn pick_folder(initial: Option<&str>) -> Option<String> {
    unsafe {
        let init_hr = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let did_init = init_hr.is_ok();
        let result = (|| -> Option<String> {
            let dialog: IFileOpenDialog = CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER).ok()?;
            let mut opts = dialog.GetOptions().ok()?;
            opts |= FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM;
            dialog.SetOptions(opts).ok()?;
            if let Some(path) = initial.filter(|s| !s.is_empty()) {
                let wide: Vec<u16> = path.encode_utf16().chain(std::iter::once(0)).collect();
                if let Ok(item) = SHCreateItemFromParsingName::<_, _, IShellItem>(PCWSTR(wide.as_ptr()), None) {
                    let _ = dialog.SetFolder(&item);
                }
            }
            dialog.Show(None).ok()?;
            let item = dialog.GetResult().ok()?;
            let pwstr = item.GetDisplayName(SIGDN_FILESYSPATH).ok()?;
            let s = pwstr.to_string().ok();
            CoTaskMemFree(Some(pwstr.0 as *const _));
            s
        })();
        if did_init { CoUninitialize(); }
        result
    }
}
