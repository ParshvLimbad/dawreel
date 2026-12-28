# DawReel Lite (Tauri prototype)

The same page as the Electron app in `../src`, with recording, windows and files written in Rust. Windows only.

- `src/capture.rs`: screen (Windows Graphics Capture), system sound (WASAPI loopback), H.264 and AAC (Media Foundation)
- `src/main.rs`: panel, frame, hotkeys, files
- `bridge.js`: gives the page the same `daw` object the Electron preload does

Each take keeps `sound.wav`, a 32-bit float copy of the system sound, next to `clip.mp4`. Exports are made from the WAV.

Build: `npm install` in the repo root, then `cargo build --release` here. The exe needs the WebView2 runtime, which Windows 11 includes.
Test: `dawreel-lite.exe --selftest --data=C:\some\empty\folder` (results in `selftest.json`).
