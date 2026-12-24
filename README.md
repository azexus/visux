# Visux

An offline music visualizer for Linux. It plays MP3s and draws them in pure black and white: bars, an
oscilloscope, a vectorscope, a spectrum, and an estimate of the song's bass line and melody. A rough
LUFS meter is always on screen. Songs can be exported as videos.

![The spectrum view](docs/screenshot.png)

## Install

Get the latest version from the [releases page](https://github.com/azexus/visux/releases). For Debian, Ubuntu
and Mint, take the `.deb`:

```sh
sudo apt install ./visux_<version>_amd64.deb
```

For others there is an AppImage: make it executable and run it. Some Ubuntu 24.04-based systems stop AppImages
from using Chromium's sandbox. Use the `.deb` there, as turning the sandbox off isn't a fix.

Visux works offline. It blocks all network requests, and has no telemetry and no automatic updates.

## Keys

| Key | Does |
| --- | --- |
| Space | Play or pause |
| ← → | Back or forward 5 seconds |
| ↑ ↓ | Volume |
| N, P | Next, previous |
| 1 2 3 4 5 | Bars, scope, vector, notes, spectrum |
| C | Combined view on or off |
| F, or double-click | Full screen |
| V | Overlay on or off |
| M | Bars as a visualizer or a frequency monitor |
| R | Reset the monitor's peaks |
| O, Q, S | Open files, queue, settings |
| E | Export a video |
| D | Desktop audio on or off |
| Ctrl+Q | Quit |

## Desktop audio

Desktop audio shows whatever the computer is playing instead of an MP3. It records the monitor of the
default output with `parec` (from `pulseaudio-utils`), follows it when you switch outputs, and works with
PulseAudio and PipeWire. Nothing is stored or sent anywhere. The title comes from the media player over
MPRIS, or is the name of the app if it doesn't offer one. There are no notes, as those need the whole song.

## Video export

Export turns the current song into an MP4 while you go on using Visux. At 1080p that takes about as long as the
song, and at 4K two to three times as long. Up to three visualizers, the title and the time each have a place
that can be moved, in one layout for 16:9 and one for 9:16. Everything else looks as set in Settings. Only opened
songs of up to 15 minutes can be exported, not desktop audio.

| Made for | Picture | Limits kept to |
| --- | --- | --- |
| YouTube | 1080p or 4K, 25 to 100 Mbit/s | None needed |
| Instagram, TikTok | 1080p, about 18 Mbit/s, dots at least 2 pixels wide | 25 Mbit/s, 1920 pixels across |

Instagram's documentation also allows no more than 300 MB, which dithering reaches after about 2:40. Longer songs
need a pixel size of 4 to stay below it; the export panel says so.

Either way the file is H.264 High with closed GOPs (half a second for YouTube, 2 seconds for the others), 4:2:0, BT.709, at 30 or 60 fps, with AAC-LC
stereo sound at 48 kHz, the index at the front and no edit lists. That is what
[YouTube](https://support.google.com/youtube/answer/1722171) and
[Instagram](https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-user/media)
ask for. Chromium encodes the picture; it has no AAC encoder on Linux, so `src/renderer/src/video/aac.ts` is one.

## Frequency monitor

The bars can show exact levels instead of a shaped picture: dBFS on a fixed scale, evenly spaced octaves and
no smoothing. A full-scale tone in both channels reads 0 dB. The line above each bar is the highest it has
been since the song was opened; point at a bar to read it. Sub, kick, snare, melody and hi-hats are frequency
ranges, so anything that sounds in a range counts towards it.

## Overlay

The overlay is a small window above your other apps. Drag it anywhere to move it and drag its corner to
resize it. Its title bar and seek bar go after a moment and come back when you point at it. Right-click it to
choose what it shows, and to turn the tube's ruler, the floating bar and the loudness meter on or off. Minimise
Visux while you use it, so only the overlay is drawn. X11 only.

## Development

You need Node.js 24 and Linux.

```sh
npm install
npm run dev         # with live reload
npm run typecheck
npm test
npm run dist        # the .deb and the AppImage, in dist/
```

### How it fits together

- `src/main` owns the window, the files you open and `settings.json`. It blocks all network requests.
- `src/preload` exposes a few functions to the page. The page gets ids for files, never paths.
- `src/shared/settings.ts` has every setting, its default and its range, and repairs broken settings files.
- `src/renderer/src/loop.ts` is the one animation loop. It measures the audio (`audio/`), then draws
  (`gl/`). React only handles the controls (`ui/`).
- `src/renderer/src/picture.ts` turns measurements into what to draw. The live loop uses it, and so does the
  worker in `video/`, which measures the decoded song frame by frame, encodes it and sends the file to the main
  process in pieces.
- `src/renderer/src/notes` works out the notes in a worker and caches them by file hash. Raise
  `ANALYSIS_VERSION` in `analyze.ts` whenever a change there alters the results.

Songs over 15 minutes are streamed instead of decoded into memory, and don't get notes.

### Extending it

- **Background:** replace the shader in `gl/background.ts`. It writes a brightness from 0 to 1 and gets the
  time, which runs faster with more bass, and a ripple for each of the last few beats. The dithering comes after.
- **Dither pattern:** add a name to `PATTERNS` in `settings.ts` and to `PATTERN_NAMES` in `ui/names.ts`, and its
  threshold to `DITHER` in `gl/shaders.ts`.
- **Visualizer:** add a name to `VISUALIZERS` in `settings.ts`, then follow the type errors. It needs a shader in
  `gl/shaders.ts` and a method in `gl/renderer.ts` that `draw` calls.
- **Font:** `scripts/make-pixel-font.py` rebuilds Visux Mono from JetBrains Mono. Add characters to `CHARS` there.
- **Icon:** replace the PNGs in `build/icons`, and `src/renderer/src/assets/logo.png` for the logo in the app.

## Licence

[MIT](LICENSE). The fonts are under the SIL Open Font License, with the full texts in `licenses/`.
