# Sprite Smear

Sprite Smear generates **smear frames** for pixel-art sprite animations. Load a sprite sheet, a set of frame images, or an animated GIF. The app measures how every part of the sprite moves between frames, finds the moves that are too fast for the eye to follow, and adds smears there. Then it exports a new sprite sheet.

![Sprite Smear](docs/screenshot.png)

It can draw four kinds of effect:

- **Stretch smear:** the moving part stretched along its path, straight or **curved** (swings and punches are fitted as rotations around the joint and smeared along arcs).
- **Multiples:** copies of the moving part spaced along the path.
- **Motion lines:** speed lines trailing from the back edge.
- **Afterimages:** echoes of the previous frames.

With **Palette lock** on, every generated pixel is a color from your sprite (or from a palette file you load). Fades use dithering instead of semi-transparency, so the output is still clean pixel art.

Runs on Windows, macOS and Linux (Electron). The same engine is also available as a command-line tool.

---

## Download and run

Ready-to-run builds need no installation and no Node.js:

| System | File | How to run |
|---|---|---|
| Windows 10/11 x64 | `SpriteSmear-1.0.0-Windows-portable.exe` | Double-click. It's a single portable file. If SmartScreen warns about an unsigned app, click *More info* → *Run anyway*. |
| Linux x64 | `SpriteSmear-1.0.0-Linux-x86_64.AppImage` | `chmod +x` it, then run it. Needs `libfuse2`, or use `--appimage-extract-and-run`. |
| macOS 11+ (Apple Silicon & Intel, GitHub builds) | `SpriteSmear-1.0.0-macOS-universal.zip` | Same as below. |
| macOS 11+ (Apple Silicon) | `SpriteSmear-1.0.0-macOS-arm64.zip` | Unzip, then right-click the app → *Open* (or, on macOS 15+, *System Settings → Privacy & Security → Open Anyway*). |
| macOS 11+ (Intel) | `SpriteSmear-1.0.0-macOS-x64.zip` | Same as above. |

The builds are not code-signed. If macOS reports the app as "damaged", run `xattr -cr "/Applications/Sprite Smear.app"` and `codesign --force --deep -s - "/Applications/Sprite Smear.app"` once. `RUN-ME.txt` has the details.

## Running from source

You need [Node.js](https://nodejs.org) 18 or newer.

```bash
npm install
npm start
```

Then **drop a file onto the window**, or use one of the built-in samples on the start screen.

1. **Load.** Sheets are sliced automatically. The grid is drawn over the source preview so you can check it; fix it under *Frames* if needed. Set the playback speed under *Timing*. GIFs keep their own per-frame delays.
2. **Tune.** Pick a preset, or use the four *Quick controls*:
   - **Intensity:** how long the smears are.
   - **Sensitivity:** how easily a move counts as fast.
   - **Output:** insert new in-between frames, or paint onto the existing frames.
   - **In-betweens:** how many frames to insert.
   
   The preview shows the original and the result side by side.
3. **Check the timeline.** Every move between two frames has a speed bar. Highlighted bars are smeared. **Click a bar** to force or skip that move, scale its strength, set its direction, or give it a different number of in-betweens.
4. **Export** (Ctrl+E) one of:
   - a sprite sheet PNG plus an Aseprite-style JSON with frame rectangles and durations
   - an animated GIF
   - one PNG per frame
   - your settings as a JSON file

Tick **Explain** at the top of the settings panel to show a one-line description under every control. Hovering any label shows the same text. A dot after a label means the setting differs from its default. The ↺ icon resets that section.

### Explorer right-click menu (Windows)

The first time Sprite Smear starts on Windows, it asks once whether to add itself to the right-click menu for image files (PNG, GIF, JPEG, WebP, BMP). It never asks again, whatever the answer. If you say yes, right-clicking an image shows:

```
JAB GameDev Tools  ▸  Open in Sprite Smear
```

On Windows 11 it's under *Show more options*. Select several frame images, choose the entry, and they open together as one animation. You can turn the entry on or off at any time under **File ▸ Show in Explorer Right-Click Menu**. From a script, use `"Sprite Smear.exe" --register-context-menu` or `--unregister-context-menu`. If you move the portable `.exe`, the entry follows it on the next launch.

The entry follows the shared **JAB GameDev Tools** convention (`docs/CONVENTION.md`, protocol 1, ToolId `SpriteSmear`). All JAB tools share one parent entry, nothing needs admin rights, and the last JAB tool removed cleans up the shared keys and icon. Everything is written under `HKEY_CURRENT_USER\Software\Classes` using Windows' own `reg.exe`.

### Shortcuts

| Key | Action | Key | Action |
|---|---|---|---|
| Space | Play / pause | ← → | Step frames |
| 1 / 2 / 3 | Side by side / result / original | + / − | Zoom |
| M | Motion arrows | O | Onion skin |
| Ctrl+O | Open | Ctrl+E | Export |
| Ctrl+S | Save settings | F1 | Help |

### Building the standalone apps

```bash
npm run dist:linux    # portable AppImage
npm run dist:win      # portable single-file .exe (works from Linux/macOS too, no Wine needed)
npm run dist:mac      # .app zips for Apple Silicon and Intel
```

**Automatic builds on GitHub.** `.github/workflows/build.yml` runs the tests and builds all three platforms on every push. The files appear under the workflow run's *Artifacts*. Pushing a version tag (`git tag v1.0.1 && git push --tags`) also creates a GitHub Release with the files attached. On GitHub's Mac runner, macOS is built as one universal app (Apple Silicon and Intel) and ad-hoc signed, so the "damaged" message doesn't appear. Users still confirm the first launch once.

Output goes to `dist/`. The Windows icon and version info are set by `build/after-pack.cjs` using [resedit](https://github.com/jet2jet/resedit-js), so Windows builds don't need Wine. To ship macOS builds without the first-launch warning, build on a Mac with an Apple Developer ID; electron-builder then signs and notarizes them. `npm run icons` regenerates the icon set from `build/make-icon.js`.

---

## How detection works

For each pair of consecutive frames the app works out where every changed pixel came from:

- **Whole sprite:** the entire sprite shifted (jumps, dashes, projectiles).
- **Moving parts:** block matching finds a motion vector for each small piece that changed. Pixels that are identical in both frames stay still, so only the arm or weapon smears, not the body.
- **Curved swing:** if a rotation around a joint explains the change better than straight vectors, the move is treated as an arc. Every effect then follows the curve.

*Auto* picks among these on its own. You can see the result with **Motion** (arrows on the original).

A move counts as **fast** when the moving part travels **farther than its own thickness** across the motion. At that point the two positions no longer overlap, and the eye sees a jump instead of movement. *Sensitivity* scales that threshold. You can also switch to a fixed px/frame, a px/second threshold (which accounts for frame durations), or "the N fastest moves".

## How the smear is drawn

Each moving pixel is swept back along its own path. With **Stretch ↔ sweep** at 1, pixels nearer the back edge get longer trails, so the shape's own color bands are stretched rather than streaked. *Taper*, *Ragged ends* and *Fade out* shape the tail. *Color* can keep the sprite's colors, step darker or lighter through the palette's shade ramps, use one flat average color, or use a custom color.

In-between frames are placed at even steps between the two poses. The pose under the smear can be moved partway (interpolated), left out ("smear only", the traditional look), or taken from the previous or next frame. By default the in-betweens **borrow time** from the frame before them, so the animation's total length doesn't change.

---

## Command line

The CLI uses the same engine and settings.

```bash
node cli/smear.js hero.png --frame 32x32 --fps 12 --preset snappy -o hero-smeared.png --gif preview.gif
node cli/smear.js attack.gif --set smear.color=darken --set lines.enabled=true --report
node cli/smear.js frame_*.png --palette pico8.gpl --override 3:on,strength=1.5 --override 5:off
node cli/smear.js --list-settings      # every key, default and description
node cli/smear.js --list-presets
```

`--settings file.json` loads settings saved from the app (File ▸ Save Settings), so you can tune a look in the app and batch-process with it. `--report` prints each move's distance, thickness, speed relative to the threshold, and the method used.

## Supported files

- **Input:** PNG, GIF (animated), JPEG, WebP, BMP. Use one sheet, several frame files (natural filename order), or a GIF.
- **Palettes:** GIMP `.gpl`, JASC `.pal`, `.hex`, Paint.NET `.txt`, or an image of swatches.
- **Output:** PNG sprite sheet plus JSON in Aseprite's hash or array format. Each frame also gets a `smear` field saying whether it is a source frame, a painted frame, or an added in-between. GIF and PNG frames are also available.

## Project layout

```
electron/        main process (window, menu, native save dialogs) and preload bridge
  jabmenu.cjs    JAB GameDev Tools context-menu protocol (registry-agnostic)
  winreg.cjs     Windows registry adapter (reg.exe query/import, SHChangeNotify)
  context-menu.cjs  Sprite Smear's entry: first-run question, File-menu toggle, CLI flags
build/           app icon, Windows resource hook, packaging notes
src/index.html   UI
src/app/         renderer: controller, settings panels, worker, file I/O
src/core/        the engine — plain JavaScript with no DOM or Node dependencies
  settings.js    single schema for defaults, UI, help text, presets and CLI
  motion.js      motion analysis (whole / block matching / changed area / rotation fit)
  effects.js     stretch smear, multiples, motion lines, afterimages
  pipeline.js    detection, overrides, timing, output assembly
  palette.js     palette extraction & files, OKLab matching, shade ramps, dithering
  gif.js sheet.js raster.js project.js
cli/             command-line front end
examples/        sample generator; examples/samples has ready-made sheets
test/            engine, context-menu protocol and first-run tests (npm test)
```

Every control in the app comes from `src/core/settings.js`. Adding a field there adds it to the UI, the presets, the saved settings and the CLI's `--set` at the same time.

## Settings reference

#### Input · Frames

| Key | Default | Values | What it does |
|---|---|---|---|
| `input.sliceMode` | `size` | `size` `count` | Describe the grid either by the size of one frame, or by how many columns and rows the sheet has. |
| `input.frameW` | `32` | 1 – 4096 px | Width of one frame in pixels. |
| `input.frameH` | `32` | 1 – 4096 px | Height of one frame in pixels. |
| `input.cols` | `1` | 1 – 512 | Number of frames across the sheet. |
| `input.rows` | `1` | 1 – 512 | Number of frames down the sheet. |
| `input.frameCount` | `0` | 0 – 4096 | Only use the first N frames (0 = all). Handy when the last row of a sheet is partly empty. |
| `input.skipEmpty` | `trailing` | `trailing` `all` `none` | Fully transparent grid cells can be dropped. "Trailing" keeps intentional blank frames inside the animation. |
| `input.offsetX` | `0` | 0 – 4096 px | Pixels to skip at the left edge of the sheet before the first frame. |
| `input.offsetY` | `0` | 0 – 4096 px | Pixels to skip at the top edge of the sheet before the first frame. |
| `input.spacingX` | `0` | 0 – 512 px | Horizontal gap between frames on the sheet. |
| `input.spacingY` | `0` | 0 – 512 px | Vertical gap between frames on the sheet. |

#### Input · Timing

| Key | Default | Values | What it does |
|---|---|---|---|
| `input.timing` | `fps` | `fps` `ms` `source` | "From GIF" keeps each frame's own delay when you load an animated GIF; for other files it falls back to FPS. |
| `input.fps` | `12` | 1 – 60 | Playback speed of the source animation. |
| `input.frameMs` | `100` | 10 – 5000 ms | Duration of every source frame. |
| `input.loop` | `true` | true / false | If on, the jump from the last frame back to the first is checked for fast motion too. |

#### Input · Background

| Key | Default | Values | What it does |
|---|---|---|---|
| `input.keyMode` | `none` | `none` `auto` `color` | Turns a solid background color into transparency before processing. |
| `input.keyColor` | `#ff00ff` | hex color | Background color to remove. |
| `input.keyTolerance` | `0` | 0 – 64 | How close a color must be to count as background (0 = exact match). |

#### Quick controls

| Key | Default | Values | What it does |
|---|---|---|---|
| `quick.intensity` | `1` | 0 – 2 | Master length for every effect. 1 = smears reach back to where the sprite was on the previous frame. |
| `detect.sensitivity` | `0.5` | 0 – 1 | How easily a frame counts as "fast". Higher = more frames get smears. The timeline bars show each frame's speed against this threshold. |
| `output.mode` | `insert` | `insert` `paint` `both` | "Add in-betweens" inserts new smear frames between fast frames. "Paint on frames" keeps the frame count and draws the smear onto the frame after the fast move. |
| `output.inbetweens` | `1` | 1 – 6 | How many smear frames to insert for each fast move. |

#### Detection

| Key | Default | Values | What it does |
|---|---|---|---|
| `detect.method` | `auto` | `auto` `parts` `region` `whole` | Auto picks "Whole sprite" when the entire sprite shifts (jumps, dashes) and "Moving parts" otherwise (sword swings, punches). Use "Changed area" if parts give messy directions. |
| `detect.threshold` | `auto` | `auto` `pxPerFrame` `pxPerSec` `topN` | Auto flags a move when the moving part travels farther than its own thickness, the point where the eye stops seeing motion and sees a jump. Sensitivity scales this. |
| `detect.pxPerFrame` | `6` | 1 – 64 px/frame | Moves at least this far between two frames are fast. Sensitivity is ignored in this mode. |
| `detect.pxPerSec` | `300` | 10 – 2000 px/s | Speed (distance ÷ frame duration) above which a move is fast. Accounts for frames with different durations. |
| `detect.topN` | `2` | 1 – 64 | Smear exactly this many moves: the fastest ones. |
| `detect.arcs` | `true` | true / false | Detect rotations (sword swings, punches, kicks) and draw their smears along arcs around the joint, not straight lines. |
| `detect.minMove` | `4` | 0 – 16 px | Moves shorter than this are never smeared, whatever the other settings. |
| `detect.minPixels` | `4` | 1 – 1000 px | Ignore frames where fewer pixels than this move (blinks, small sparkles). |
| `detect.lockStatic` | `true` | true / false | Pixels identical in both frames are treated as not moving, so only the parts that actually moved get smeared. |
| `detect.colorTolerance` | `0` | 0 – 64 | Colors this close count as "unchanged". Raise it for sprites with noise or slight color shifts between frames. |
| `detect.blockSize` | `0` | 0 – 32 px | Size of the pieces tracked by block matching (0 = automatic). Smaller follows fine detail but is noisier. |
| `detect.searchRadius` | `0` | 0 – 512 px | Farthest a piece can move between frames (0 = automatic, about 60% of the frame size). |
| `detect.smoothing` | `true` | true / false | Removes stray motion vectors by comparing each piece with its neighbours. |
| `detect.minConfidence` | `0.45` | 0 – 1 | Pieces whose best match is worse than this use the whole changed area's motion instead. |

#### Stretch smear

| Key | Default | Values | What it does |
|---|---|---|---|
| `smear.enabled` | `true` | true / false | Turns the effect on or off. |
| `smear.applyTo` | `both` | `both` `inbetween` `destination` | Which frames get this effect: new in-betweens, the frame right after the fast move, or both. |
| `smear.length` | `1` | 0 – 2 | Trail length relative to the distance moved (1 = back to the previous position). Multiplied by Intensity. |
| `smear.elongation` | `0.7` | 0 – 1 | 1 = the shape is stretched, keeping its color bands. 0 = a solid sweep where the front colors streak back. |
| `smear.direction` | `behind` | `behind` `ahead` `both` | "Reach ahead" stretches toward where the sprite is going (only visible on in-betweens). |
| `smear.taper` | `0.45` | 0 – 1 | Narrows the trail toward its end. 0 = straight-sided, 1 = comes to a point. |
| `smear.jitter` | `0.35` | 0 – 1 | Randomly shortens each row of the trail for a dry-brush, streaky end. |
| `smear.fade` | `0.3` | 0 – 1 | How much of the tail dissolves away. Fades use a pixel-art dither pattern rather than semi-transparency, so the result stays crisp. |
| `smear.color` | `source` | `source` `darken` `lighten` `flat` `custom` | Darken and lighten step through the palette, so the trail never uses a color outside it. |
| `smear.colorSteps` | `1` | 1 – 6 | How many palette shades the trail moves through by the tail. |
| `smear.customColor` | `#ffffff` | hex color | Trail color (snapped to the palette when Palette lock is on). |
| `smear.layer` | `behind` | `behind` `front` | Behind keeps the sprite's silhouette crisp; in front gives a heavier, more blurred look. |

#### Multiples

| Key | Default | Values | What it does |
|---|---|---|---|
| `multiples.enabled` | `false` | true / false | Turns the effect on or off. |
| `multiples.applyTo` | `both` | `both` `inbetween` `destination` | Which frames get copies. |
| `multiples.count` | `2` | 1 – 8 | Number of copies. |
| `multiples.spread` | `1` | 0.1 – 2 | How far back the copies reach (1 = the farthest copy sits at the previous position). Multiplied by Intensity. |
| `multiples.scope` | `moving` | `moving` `whole` | "Moving parts" copies only the limb or object that moved. |
| `multiples.style` | `full` | `full` `silhouette` `outline` | How each copy is drawn. |
| `multiples.darken` | `1` | 0 – 4 | Each copy is this many palette shades darker than the one in front of it. |
| `multiples.color` | `#3b2f5c` | hex color | Color for silhouettes and outlines. |
| `multiples.fade` | `0.4` | 0 – 1 | Farther copies dissolve more. Fades use a pixel-art dither pattern rather than semi-transparency, so the result stays crisp. |

#### Motion lines

| Key | Default | Values | What it does |
|---|---|---|---|
| `lines.enabled` | `false` | true / false | Turns the effect on or off. |
| `lines.applyTo` | `both` | `both` `inbetween` `destination` | Which frames get speed lines. |
| `lines.count` | `3` | 1 – 24 | Maximum number of lines. |
| `lines.spacing` | `3` | 1 – 16 px | Minimum distance between lines. |
| `lines.length` | `0.9` | 0.1 – 3 | Line length relative to the distance moved. Multiplied by Intensity. |
| `lines.minLength` | `3` | 1 – 64 px | Lines are never shorter than this. |
| `lines.gap` | `1` | 0 – 16 px | Empty space between the sprite and where the lines start. |
| `lines.jitter` | `0.4` | 0 – 1 | Varies line length and start position. |
| `lines.thickness` | `1` | 1 – 4 px | Line thickness. |
| `lines.color` | `source` | `source` `darkest` `lightest` `custom` | Line color. "Sprite color" uses the color of the edge the line comes from. |
| `lines.customColor` | `#ffffff` | hex color | Line color (snapped to the palette when Palette lock is on). |
| `lines.fade` | `0.5` | 0 – 1 | How much of each line dissolves toward its end. |
| `lines.follow` | `local` | `local` `average` | "Follow each part" bends lines with swings and arcs; "All parallel" uses the average direction. |

#### Afterimages

| Key | Default | Values | What it does |
|---|---|---|---|
| `ghosts.enabled` | `false` | true / false | Turns the effect on or off. |
| `ghosts.applyTo` | `both` | `both` `inbetween` `destination` | Which frames get afterimages. |
| `ghosts.count` | `2` | 1 – 6 | How many previous frames to echo. |
| `ghosts.scope` | `moving` | `moving` `whole` | Echo only what moved, or the entire previous pose. |
| `ghosts.style` | `tint` | `full` `tint` `silhouette` | How each echo is colored. |
| `ghosts.darken` | `1` | 0 – 4 | Palette shades darker per echo. |
| `ghosts.color` | `#5fcde4` | hex color | Tint / silhouette color (snapped to the palette when Palette lock is on). |
| `ghosts.tintAmount` | `0.6` | 0 – 1 | How strongly echoes are pushed toward the tint color. |
| `ghosts.fade` | `0.5` | 0 – 1 | Older echoes dissolve more. Fades use a pixel-art dither pattern rather than semi-transparency, so the result stays crisp. |

#### Palette

| Key | Default | Values | What it does |
|---|---|---|---|
| `palette.lock` | `true` | true / false | Every generated pixel uses a color from the palette. The palette is read from your sprite, or you can load a palette file. |
| `palette.metric` | `oklab` | `oklab` `rgb` | How the closest palette color is chosen. Perceptual matches what your eye sees. |
| `palette.maxColors` | `256` | 2 – 256 | If the sprite has more colors than this, the palette is reduced (median cut). |
| `palette.dither` | `bayer4` | `bayer2` `bayer4` `bayer8` `checker` `noise` | Pattern used for every fade. |

#### In-betweens & output

| Key | Default | Values | What it does |
|---|---|---|---|
| `output.base` | `interpolate` | `interpolate` `none` `next` `previous` | What sits under the smear on an inserted frame. "Smear only" makes the moving part pure smear, the most traditional look. |
| `output.timing` | `split` | `split` `fixed` `match` | "Borrow" shortens the previous frame so the animation's total length stays the same. |
| `output.splitFraction` | `0.5` | 0.1 – 0.9 | Share of the previous frame's time given to the in-betweens. |
| `output.fixedMs` | `40` | 10 – 2000 ms | Duration of each in-between frame. |
| `output.margin` | `0` | 0 – 256 px | Adds empty space around every frame so smears are not cut off at the frame edge. |
| `output.seed` | `1` | 0 – 999999 | Change for a different random pattern in ragged ends, lines and noise dither. Same seed = same result. |

#### Export

| Key | Default | Values | What it does |
|---|---|---|---|
| `export.columns` | `0` | 0 – 512 | 0 = keep the source sheet's column count (or one row for GIFs and separate files). |
| `export.padding` | `0` | 0 – 64 px | Empty border around each frame on the sheet. |
| `export.json` | `hash` | `hash` `array` `none` | Frame rectangles and durations, in the same JSON layout Aseprite exports. Most engines and importers read it. |
| `export.gifScale` | `4` | 1 – 16 × | Upscale factor for GIF export (nearest-neighbour). |
| `export.gifBackground` | `transparent` | `transparent` `color` | GIF backdrop. |
| `export.gifColor` | `#222034` | hex color | Solid GIF background color. |

## License

MIT
