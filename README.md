# DawReel

Record a vertical slice of your DAW with its sound, then turn it into a 9:16 reel. Windows, free, no account, nothing is uploaded.

![Editor](docs/editor.png)

## Use it

Download `DawReel-1.0.0.exe` from [Releases](https://github.com/ParshvLimbad/dawreel/releases/latest). No install needed.

1. Open your project in your DAW, then start DawReel.
2. Drag the green frame over the part you want. The DAW stays clickable through it.
3. Press **Record** or `Ctrl+Shift+F9`, play your beat, press it again to stop.
4. Trim, add text, pick a look, press **Export reel**. The MP4 lands in `Videos\DawReel`.

Exports are 1080p MP4 (H.264, AAC) at 60 or 30 fps.

## Features

- **Instant replay:** turn it on and `Ctrl+Shift+F10` saves the last 30 seconds, after the good moment already happened
- **Follow playhead (optional):** the playhead stays in one place while the notes move past it. Turn it on before recording; you can switch it off per reel in the editor
- **Countdown:** 3 or 5 seconds, so you can get to the play button
- **Smart trim:** detects the BPM, snaps cuts to the beat, and finds the loudest 15 or 30 seconds for you
- **Sound:** slowed, sped up, reverb, volume, fades, and full-level boost for quiet recordings
- **Picture:** your DAW, a visualizer (Ring, Bars, Scope) with your cover art, or your own video under the beat
- **Shapes:** 9:16, 4:5, 1:1 and 16:9, cropped to fill or shown whole with a blurred background
- **Looks:** Film, Mono, VHS, CRT, Leak, Dream, Neon, Pixel, Glitch, plus glow
- **Motion:** zoom, shake or flash on every kick
- **Text:** four styles, five animations, start and end times, drag it on the preview
- **Extras:** progress bar, live waveform, your @handle on every reel, cover image export

Every take is kept, so you can reopen and re-export it later.

## Good to know

- It records everything Windows plays, so mute other apps.
- **"No sound yet" while your DAW is playing?** Some ASIO drivers bypass Windows audio. Switch the DAW to a Windows output (in FL Studio: Options > Audio settings > *FL Studio ASIO* or *Primary Sound Driver*).
- Follow playhead can only scroll through what is visible on your screen, so zoom your playlist until the part you want fits.
- A take can be up to 3 minutes long.
- DawReel's own windows are hidden from screen capture. Start it with `--visible` if you want to film DawReel itself.
- The exe is not code signed, so Windows SmartScreen may warn on first start.

## Run from source

Needs Node.js 22 or newer.

```
npm install
npm start
npm test        # records a generated signal, exports every feature, checks size, length, sync and BPM
npm run dist    # builds the portable exe into dist/ (keep the folder path short, Windows limits it)
```

If Electron's download was skipped during install, run `node node_modules/electron/install.js`.

## License

MIT. Media encoding uses [Mediabunny](https://mediabunny.dev) (MPL-2.0).
