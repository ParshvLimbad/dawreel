//! Hands one finished video to a phone on the same network. It serves only that file, only under a random
//! address, and only until the window with the QR code closes or ten minutes pass.
use std::fs::File;
use std::io::{Read, Seek, SeekFrom, Write};
use std::net::{Ipv4Addr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU8, AtomicUsize, Ordering::Relaxed};
use std::sync::Arc;
use std::time::{Duration, Instant};

use windows::Win32::NetworkManagement::IpHelper::{GetAdaptersAddresses, GAA_FLAG_INCLUDE_GATEWAYS, IP_ADAPTER_ADDRESSES_LH};
use windows::Win32::NetworkManagement::Ndis::IfOperStatusUp;
use windows::Win32::Networking::WinSock::{AF_INET, SOCKADDR_IN};
use windows::Win32::Security::Cryptography::{BCryptGenRandom, BCRYPT_USE_SYSTEM_PREFERRED_RNG};

const OPEN_FOR: Duration = Duration::from_secs(600);
const PAGE: &str = include_str!("phone.html");

/// 0 waiting, 1 opened on the phone, 2 downloaded, 3 no longer shared.
pub struct Share { pub url: String, pub state: Arc<AtomicU8>, stop: Arc<AtomicBool> }
impl Drop for Share { fn drop(&mut self) { self.stop.store(true, Relaxed); } }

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

pub fn start(file: PathBuf, ip: Ipv4Addr) -> Result<Share, String> {
    let mut secret = [0u8; 16];
    unsafe { BCryptGenRandom(None, &mut secret, BCRYPT_USE_SYSTEM_PREFERRED_RNG) }.ok().map_err(|e| e.message())?;
    let key: String = secret.iter().map(|b| format!("{b:02x}")).collect();
    let server = TcpListener::bind((ip, 0)).map_err(|e| format!("Could not start sharing: {e}"))?;
    server.set_nonblocking(true).map_err(|e| e.to_string())?;
    let url = format!("http://{}/{key}", server.local_addr().map_err(|e| e.to_string())?);
    let (state, stop) = (Arc::new(AtomicU8::new(0)), Arc::new(AtomicBool::new(false)));
    let share = Share { url, state: state.clone(), stop: stop.clone() };
    std::thread::spawn(move || {
        let (began, busy) = (Instant::now(), Arc::new(AtomicUsize::new(0)));
        while !stop.load(Relaxed) && began.elapsed() < OPEN_FOR {
            match server.accept() {
                Ok((s, _)) if busy.load(Relaxed) < 16 => {
                    let (file, key, state, busy) = (file.clone(), key.clone(), state.clone(), busy.clone());
                    busy.fetch_add(1, Relaxed);
                    std::thread::spawn(move || { let _ = answer(s, &file, &key, &state); busy.fetch_sub(1, Relaxed); });
                }
                Ok(_) => {}
                Err(_) => std::thread::sleep(Duration::from_millis(40)),
            }
        }
        state.store(3, Relaxed);
    });
    Ok(share)
}

fn answer(mut s: TcpStream, file: &Path, key: &str, state: &AtomicU8) -> std::io::Result<()> {
    s.set_nonblocking(false)?;
    s.set_read_timeout(Some(Duration::from_secs(10)))?;
    s.set_write_timeout(Some(Duration::from_secs(30)))?;
    let (mut head, mut part) = (vec![], [0u8; 2048]);
    let deadline = Instant::now() + Duration::from_secs(15);
    while !head.windows(4).any(|w| w == b"\r\n\r\n") {
        let n = s.read(&mut part)?;
        if n == 0 || head.len() > 16_384 || Instant::now() > deadline { return Ok(()); }
        head.extend_from_slice(&part[..n]);
    }
    let head = String::from_utf8_lossy(&head).into_owned();
    let mut lines = head.split("\r\n");
    let mut first = lines.next().unwrap_or("").split(' ');
    let (method, path) = (first.next().unwrap_or(""), first.next().unwrap_or(""));
    let common = "Cache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n";
    let what = path.strip_prefix('/').and_then(|p| p.strip_prefix(key));
    if !matches!(method, "GET" | "HEAD") || !matches!(what, Some("" | "/video" | "/save")) {
        return s.write_all(format!("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n{common}\r\n").as_bytes());
    }
    let what = what.unwrap_or("");
    if what.is_empty() {
        let _ = state.compare_exchange(0, 1, Relaxed, Relaxed);
        let page = PAGE.replace("{key}", key);
        s.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nContent-Security-Policy: default-src 'none'; media-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'\r\n{common}\r\n", page.len()).as_bytes())?;
        return if method == "GET" { s.write_all(page.as_bytes()) } else { Ok(()) };
    }

    let mut f = File::open(file)?;
    let size = f.metadata()?.len();
    let asked = lines.find_map(|l| l.split_once(':').filter(|(k, _)| k.eq_ignore_ascii_case("range")).and_then(|(_, v)| v.trim().strip_prefix("bytes=")).map(str::to_string));
    let (from, to, status) = match asked.map(|r| range(&r, size)) {
        None => (0, size, "200 OK"),
        Some(Some((a, b))) => (a, b, "206 Partial Content"),
        Some(None) => return s.write_all(format!("HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */{size}\r\nContent-Length: 0\r\n{common}\r\n").as_bytes()),
    };
    let mut out = format!("HTTP/1.1 {status}\r\nContent-Type: video/mp4\r\nAccept-Ranges: bytes\r\nContent-Length: {}\r\n{common}", to - from);
    if status.starts_with("206") { out += &format!("Content-Range: bytes {from}-{}/{size}\r\n", to - 1); }
    if what == "/save" { out += &format!("Content-Disposition: attachment; filename=\"{}\"\r\n", file.file_name().unwrap_or_default().to_string_lossy()); }
    s.write_all((out + "\r\n").as_bytes())?;
    if method == "HEAD" { return Ok(()); }
    f.seek(SeekFrom::Start(from))?;
    std::io::copy(&mut f.take(to - from), &mut s)?;
    if what == "/save" && to == size { state.store(2, Relaxed); }
    Ok(())
}

/// One `a-b`, `a-` or `-n` range as (first byte, one past the last).
fn range(r: &str, size: u64) -> Option<(u64, u64)> {
    let (a, b) = r.split_once('-')?;
    let (from, to) = match (a.trim(), b.trim()) {
        ("", n) => (size.saturating_sub(n.parse().ok()?), size),
        (a, "") => (a.parse().ok()?, size),
        (a, b) => (a.parse().ok()?, b.parse::<u64>().ok()?.saturating_add(1).min(size)),
    };
    (from < to).then_some((from, to))
}
