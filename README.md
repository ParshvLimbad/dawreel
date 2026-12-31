# DawReel

Record a vertical slice of your DAW with its sound, then turn it into a 9:16 reel. Windows, free, no account, nothing is uploaded.

![Adding text, checking the safe area, trying looks and zooming the timeline](docs/demo/tour.gif)

## Use it

Download the exe from [Releases](https://github.com/ParshvLimbad/dawreel/releases/latest). No install needed. When a newer version comes out, DawReel shows an **Update available** button. To know that, it asks GitHub for the latest version number when it opens; nothing about you or your recordings is sent. Opening the font picker, or using a Google font, also downloads that font from Google Fonts (the list comes from [Fontsource](https://fontsource.org)); after that it is kept on your computer.

1. Open your project in your DAW, then start DawReel.
2. Drag the green frame over the part you want. The DAW stays clickable through it.
3. Press **Record** or `Ctrl+Shift+F9`, play your beat, press it again to stop.
4. Trim, add text, pick a look, press **Export reel**. The MP4 lands in `Videos\DawReel`.

## Features

### Record your DAW
Drag the frame over your playlist and record picture and sound together. An optional 3 or 5 second countdown gives you time to get to the play button. Record, Pause and the timer sit on the frame itself.

![Capture window with live preview, controls, and recordings list](docs/demo/capture.png)

### Record in parts
Press **Pause** (`Ctrl+Shift+F8`), move the frame somewhere else, and press **Record more**: it all becomes one reel, with no gap. **Undo part** drops the last part if it went wrong.

### Your voice
Pick a microphone and talk over the beat. Your voice is kept on its own track, so you can change its volume, or mute it, after recording. Use headphones, or the microphone also picks up the beat.

### Whole screen
Switch from **Reel** to **Whole screen** for tutorials and long sessions, up to 3 hours. It goes straight into a normal MP4 in `Videos\DawReel`, with your voice mixed in.

### Instant replay
Turn it on and `Ctrl+Shift+F10` saves the last 30 seconds, after the good moment already happened.

### Follow playhead (optional)
The playhead stays in one place while the notes move past it, as shown here. Turn it on before recording. You can switch it off per reel and choose where the line sits.

![The playhead stays in place while the notes move past it](docs/demo/follow.gif)

### Smart trim & timeline
A full-width timeline at the bottom with progressive video thumbnails, a high-res waveform that stays sharp as you zoom in (slider, buttons, `Ctrl+wheel`, `Ctrl+=`/`Ctrl+-`, middle-mouse pan), snapping to exact frames, beats and the playhead (hold `Alt` to skip it), and loudest 15/30 second detection. Resize the preview pane, timeline dock, and individual tracks however you like.

![The redesigned editor with timeline, thumbnails, waveform, and controls](docs/demo/editor.png)

### Sound
Slowed, sped up, reverb, volume, fades, and a full-level boost for quiet recordings.

![Slowed and reverb controls](docs/demo/sound.gif)

### Visualizer
Ten pictures that move with your sound: Ring, Bars, Scope, Vinyl, Cassette, Speakers, Skyline, Ridges, Piano and Card. Add a title, artist and cover art; DawReel finds the BPM and the key for you (check the key by ear). You can also put your own video under the beat.

![Eight of the ten visualizers](docs/demo/visualizer.gif)

### Looks & image adjustments
Film, Mono, VHS, CRT, Leak, Dream, Neon, Pixel and Glitch, plus glow — and brightness, contrast, color, warmth, fade, and vignette controls with one-click reset.

![Trying looks with the new UI](docs/demo/looks.gif)

### Move with the beat
Stack Zoom, Pulse, Shake, and Flash together on every kick (or leave it on None).

![Zoom, shake and flash](docs/demo/motion.gif)

### Text
Edit right on the canvas with drag-and-drop snapping, a floating toolbar, drop shadows, 13 animations, reusable style presets, 18 quick hook ideas, and a searchable Google Fonts picker. Fonts are downloaded once and then kept on your computer; the built-in ones never need the internet.

![On-screen text editor, floating toolbar, presets, and timing bar](docs/demo/text.png)

### Safe area
Flip the **Safe area** switch to see your reel under the username, caption and buttons a phone app puts on top. It is only a preview and never ends up in the video.

![The safe area with a dummy username, caption and buttons](docs/demo/safe.png)

### Shapes
9:16, 4:5, 1:1 and 16:9, cropped to fill or shown whole with a blurred background.

![Switching between shapes](docs/demo/shapes.gif)

### Extras & handle watermark
Progress bar, live waveform, and accent color — plus a dedicated **Handle** section with live preview, Google Font selection, opacity, size, color, shadow, and top/bottom placement.

![Extras and Handle watermark section](docs/demo/handle.png)

### Settings
Dark, Light or System theme, a switch for the animations, capture preferences, default handle/artist settings with live preview, keyboard shortcuts, and an About page with update checks.

![Settings with theme, animations and window options](docs/demo/settings.png)

### Export
Preview your reel before rendering, pick frame rate (60 or 30 fps), resolution (full or 720p), quality/bitrate, audio bitrate, streaming optimization, optional cover PNG, and where to save. Progress shows a big percentage and remaining time estimate with cancel support.

![Export dialog with live preview and options](docs/demo/export.png)

### Send to phone
Press **Send to phone** and scan the QR code. The reel goes straight from your PC to your phone over your own Wi-Fi: no account, no cable, no upload. Only that one file is shared, under a random address, and sharing stops when you close the window or after 10 minutes.

Every take is kept, so you can reopen and re-export it later.

## Good to know

- It records everything Windows plays, so mute other apps.
- **"No sound yet" while your DAW is playing?** Some ASIO drivers bypass Windows audio. Switch the DAW to a Windows output (in FL Studio: Options > Audio settings > *FL Studio ASIO* or *Primary Sound Driver*).
- Follow playhead can only scroll through what is visible on your screen, so zoom your playlist until the part you want fits.
- A reel recording can be up to 3 minutes long, a whole-screen one up to 3 hours. A whole-screen recording is only finished when you press Stop, so it is lost if the PC loses power.
- **Phone can't open the page?** Both devices need the same Wi-Fi (guest networks often block this), and Windows Firewall has to allow DawReel the first time it asks. A hotspot from your phone works too.
- DawReel's own windows are hidden from screen capture. To take a screenshot of DawReel itself, open Settings > Window and untick **Hide from screen capture**. The green frame always stays hidden.
- It needs the WebView2 runtime. Windows 11 has it; on Windows 10 you may have to [install it](https://developer.microsoft.com/microsoft-edge/webview2/).
- The exe is not code signed, so Windows SmartScreen may warn on first start.

## Build it yourself

Needs [Rust](https://rustup.rs), Node.js 22 or newer, and the Visual Studio C++ build tools.

```
npm install
npm start
npm test        # records the screen, exports every feature, checks size, length, sync and BPM (results: selftest-output/selftest.json)
npm run dist    # builds src-tauri/target/release/dawreel.exe
```

The page in `src/` does the editing and export. `src-tauri/` is a [Tauri](https://tauri.app) app that records the screen (Windows Graphics Capture) and system sound (WASAPI) in Rust. Each take keeps an uncompressed 32-bit copy of the sound, and exports are made from that.

## License

MIT. Media encoding uses [Mediabunny](https://mediabunny.dev) (MPL-2.0). Animations use [GSAP](https://gsap.com) under its own [no-charge license](https://gsap.com/standard-license). The Geist and DM Sans fonts are under the [SIL Open Font License](public/fonts/OFL.txt).

The React app with its timeline editor, on-screen text tools, export window and settings is by [ASDK](https://github.com/theonlyasdk).
