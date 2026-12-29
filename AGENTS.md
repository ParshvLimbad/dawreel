# DawReel — Agent Guide

DawReel is a Tauri v2 desktop app (Windows) that records a 9:16 slice (or full screen) of a DAW with system audio and edits/exports social reels locally.

## Stack

- **Frontend:** React 19, TypeScript (strict), Vite 6 (multi-page: `index.html` + `overlay.html`), Zustand 5, Radix UI (`dialog`, `select`, `tabs`, `tooltip`), `lucide-react`, CSS Modules + design tokens, Vitest.
- **Media:** `mediabunny` (MP4 mux/demux, WebCodecs encode/decode) + Web Audio API + Canvas 2D (`OffscreenCanvas`).
- **Backend (`src-tauri/`):** Rust / Tauri v2 (`main.rs` windows & IPC, `capture.rs` WGC/WASAPI/MF, `share.rs` LAN HTTP + QR, `bridge.js` injected `window.daw`).

## Architecture Rules

1. **Keep 60fps loops outside React render.** Preview rendering, `OffscreenCanvas` drag caching, `requestAnimationFrame` coalescing, Web Audio playback, and live capture polling live in `src/engine/playback.ts` and `src/engine/captureController.ts`. They read/write Zustand via `getState()`.
2. **Engine modules are pure TypeScript.** `src/engine/{draw,visuals,sound,snap,follow,parts,update}.ts` have zero React imports and must stay directly usable in export & Vitest.
3. **All Tauri IPC goes through `src/lib/ipc.ts`.** When adding a Rust command in `src-tauri/src/main.rs`, add its typed signature to `IpcCommands` in `src/lib/ipc.ts`.
4. **Design rules:** Use tokens in `src/styles/tokens.css`, DM Sans (self-hosted in `public/fonts/`), nested radii (`outer = inner + gap`), borderless solid buttons (`brightness(115%)` dark / `90%` light hover, `brightness(70%)` press), custom round checkboxes, and Windows 11 dark-mode window controls in `TitleBar.tsx`.
5. **No monkey-patching native DOM.** Use the Radix-backed primitives in `src/components/ui/`.

## Folder Map

```text
index.html / overlay.html     # Vite multi-page entries
public/fonts/                 # DM Sans woff2 fonts
src/
  main.tsx / App.tsx          # Main window shell (lazy-loads selftest.ts on ?selftest)
  overlay/                    # Transparent floating capture frame window
  styles/                     # fonts.css, tokens.css, base.css
  types/                      # daw.d.ts, project.ts
  lib/                        # ipc.ts, format.ts, settings.ts
  engine/                     # Pure TS media, canvas, audio, snap, export, capture controllers
  store/                      # Zustand: useCaptureStore, useEditorStore (60-step undo), useUiStore
  components/ui/              # Select, Dialog, Tabs, Tooltip, ButtonGroup, ChipGroup
  components/layout/          # TitleBar (with Windows 11 min/close)
  components/capture/         # CaptureView, RecordingsList
  components/editor/          # EditorView, PreviewPane, CanvasStage, 6 inspector sections, ExportFooter
  components/dialogs/         # SettingsDialog, PhoneShareDialog
  __tests__/                  # Vitest unit tests
```

## Commands

```powershell
# Fast inner-loop verification (~2s): strict TS + Vitest + Vite build
npm run verify

# Dev server with HMR (or browser preview using mock IPC)
npm run dev

# Full integration selftest inside Tauri (real capture + exports)
npm test

# Release build and update bin\dawreel.exe (includes --features tauri/custom-protocol)
npm run dist
Copy-Item C:\Users\User\.cargo\target\release\dawreel.exe bin\dawreel.exe -Force
```

Note: Cargo's release target dir on this machine is `C:\Users\User\.cargo\target\release\dawreel.exe`.
