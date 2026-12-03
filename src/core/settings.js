// Settings schema: one source of truth for defaults, UI controls, help text,
// presets and CLI parsing. Every field has a dotted key ("smear.length").

const APPLY_TO = [
  { value: 'both', label: 'Both' },
  { value: 'inbetween', label: 'In-betweens' },
  { value: 'destination', label: 'Next frame' },
];

const DITHER_HELP = 'Fades use a pixel-art dither pattern rather than semi-transparency, so the result stays crisp.';

export const INPUT_SECTIONS = [
  {
    id: 'slicing', title: 'Frames', open: true,
    help: 'How the image is cut into animation frames. A grid overlay on the source preview shows the current slicing.',
    fields: [
      { key: 'input.sliceMode', label: 'Slice by', type: 'select', default: 'size',
        options: [{ value: 'size', label: 'Frame size' }, { value: 'count', label: 'Columns × rows' }],
        help: 'Describe the grid either by the size of one frame, or by how many columns and rows the sheet has.' },
      { key: 'input.frameW', label: 'Frame width', type: 'int', min: 1, max: 4096, default: 32, unit: 'px',
        showIf: s => s.input.sliceMode === 'size', help: 'Width of one frame in pixels.' },
      { key: 'input.frameH', label: 'Frame height', type: 'int', min: 1, max: 4096, default: 32, unit: 'px',
        showIf: s => s.input.sliceMode === 'size', help: 'Height of one frame in pixels.' },
      { key: 'input.cols', label: 'Columns', type: 'int', min: 1, max: 512, default: 1,
        showIf: s => s.input.sliceMode === 'count', help: 'Number of frames across the sheet.' },
      { key: 'input.rows', label: 'Rows', type: 'int', min: 1, max: 512, default: 1,
        showIf: s => s.input.sliceMode === 'count', help: 'Number of frames down the sheet.' },
      { key: 'input.frameCount', label: 'Use frames', type: 'int', min: 0, max: 4096, default: 0,
        help: 'Only use the first N frames (0 = all). Handy when the last row of a sheet is partly empty.' },
      { key: 'input.skipEmpty', label: 'Empty frames', type: 'select', default: 'trailing',
        options: [{ value: 'trailing', label: 'Drop trailing empties' }, { value: 'all', label: 'Drop all empties' }, { value: 'none', label: 'Keep all' }],
        help: 'Fully transparent grid cells can be dropped. "Trailing" keeps intentional blank frames inside the animation.' },
      { key: 'input.offsetX', label: 'Offset X', type: 'int', min: 0, max: 4096, default: 0, unit: 'px', advanced: true,
        help: 'Pixels to skip at the left edge of the sheet before the first frame.' },
      { key: 'input.offsetY', label: 'Offset Y', type: 'int', min: 0, max: 4096, default: 0, unit: 'px', advanced: true,
        help: 'Pixels to skip at the top edge of the sheet before the first frame.' },
      { key: 'input.spacingX', label: 'Gap X', type: 'int', min: 0, max: 512, default: 0, unit: 'px', advanced: true,
        help: 'Horizontal gap between frames on the sheet.' },
      { key: 'input.spacingY', label: 'Gap Y', type: 'int', min: 0, max: 512, default: 0, unit: 'px', advanced: true,
        help: 'Vertical gap between frames on the sheet.' },
    ],
  },
  {
    id: 'timing', title: 'Timing', open: true,
    help: 'How long each source frame is shown. Speed detection and in-between timing both use this.',
    fields: [
      { key: 'input.timing', label: 'Frame timing', type: 'select', default: 'fps',
        options: [{ value: 'fps', label: 'Frames per second' }, { value: 'ms', label: 'Milliseconds per frame' }, { value: 'source', label: 'From GIF (per frame)' }],
        help: '"From GIF" keeps each frame\'s own delay when you load an animated GIF; for other files it falls back to FPS.' },
      { key: 'input.fps', label: 'FPS', type: 'range', min: 1, max: 60, step: 1, default: 12,
        showIf: s => s.input.timing === 'fps' || s.input.timing === 'source', help: 'Playback speed of the source animation.' },
      { key: 'input.frameMs', label: 'Frame time', type: 'int', min: 10, max: 5000, default: 100, unit: 'ms',
        showIf: s => s.input.timing === 'ms', help: 'Duration of every source frame.' },
      { key: 'input.loop', label: 'Loops', type: 'toggle', default: true,
        help: 'If on, the jump from the last frame back to the first is checked for fast motion too.' },
    ],
  },
  {
    id: 'background', title: 'Background', open: false,
    help: 'Sprites need a transparent background so the motion can be measured. Use this if your sheet has a solid backdrop color.',
    fields: [
      { key: 'input.keyMode', label: 'Make transparent', type: 'select', default: 'none',
        options: [{ value: 'none', label: 'Nothing (already transparent)' }, { value: 'auto', label: 'Top-left pixel color' }, { value: 'color', label: 'Chosen color' }],
        help: 'Turns a solid background color into transparency before processing.' },
      { key: 'input.keyColor', label: 'Color', type: 'color', default: '#ff00ff',
        showIf: s => s.input.keyMode === 'color', help: 'Background color to remove.' },
      { key: 'input.keyTolerance', label: 'Tolerance', type: 'range', min: 0, max: 64, step: 1, default: 0,
        showIf: s => s.input.keyMode !== 'none', help: 'How close a color must be to count as background (0 = exact match).' },
    ],
  },
];

export const SMEAR_SECTIONS = [
  {
    id: 'quick', title: 'Quick controls', open: true, quick: true,
    help: 'The four controls most people need. Everything below is fine-tuning.',
    fields: [
      { key: 'quick.intensity', label: 'Intensity', type: 'range', min: 0, max: 2, step: 0.05, default: 1,
        help: 'Master length for every effect. 1 = smears reach back to where the sprite was on the previous frame.' },
      { key: 'detect.sensitivity', label: 'Sensitivity', type: 'range', min: 0, max: 1, step: 0.05, default: 0.5,
        help: 'How easily a frame counts as "fast". Higher = more frames get smears. The timeline bars show each frame\'s speed against this threshold.' },
      { key: 'output.mode', label: 'Output', type: 'select', default: 'insert',
        options: [
          { value: 'insert', label: 'Add in-betweens' },
          { value: 'paint', label: 'Paint on frames' },
          { value: 'both', label: 'Both' },
        ],
        help: '"Add in-betweens" inserts new smear frames between fast frames. "Paint on frames" keeps the frame count and draws the smear onto the frame after the fast move.' },
      { key: 'output.inbetweens', label: 'In-betweens', type: 'int', min: 1, max: 6, default: 1,
        showIf: s => s.output.mode !== 'paint', help: 'How many smear frames to insert for each fast move.' },
    ],
  },
  {
    id: 'detect', title: 'Detection', open: false,
    help: 'How motion is measured between frames, and which frames count as fast.',
    fields: [
      { key: 'detect.method', label: 'Measure motion of', type: 'select', default: 'auto',
        options: [
          { value: 'auto', label: 'Auto' },
          { value: 'parts', label: 'Moving parts (block matching)' },
          { value: 'region', label: 'Changed area as one piece' },
          { value: 'whole', label: 'Whole sprite' },
        ],
        help: 'Auto picks "Whole sprite" when the entire sprite shifts (jumps, dashes) and "Moving parts" otherwise (sword swings, punches). Use "Changed area" if parts give messy directions.' },
      { key: 'detect.threshold', label: 'Fast means', type: 'select', default: 'auto',
        options: [
          { value: 'auto', label: 'Auto: moves farther than its own size' },
          { value: 'pxPerFrame', label: 'Pixels per frame' },
          { value: 'pxPerSec', label: 'Pixels per second' },
          { value: 'topN', label: 'The N fastest moves' },
        ],
        help: 'Auto flags a move when the moving part travels farther than its own thickness, the point where the eye stops seeing motion and sees a jump. Sensitivity scales this.' },
      { key: 'detect.pxPerFrame', label: 'Threshold', type: 'range', min: 1, max: 64, step: 1, default: 6, unit: 'px/frame',
        showIf: s => s.detect.threshold === 'pxPerFrame', help: 'Moves at least this far between two frames are fast. Sensitivity is ignored in this mode.' },
      { key: 'detect.pxPerSec', label: 'Threshold', type: 'range', min: 10, max: 2000, step: 10, default: 300, unit: 'px/s',
        showIf: s => s.detect.threshold === 'pxPerSec', help: 'Speed (distance ÷ frame duration) above which a move is fast. Accounts for frames with different durations.' },
      { key: 'detect.topN', label: 'How many', type: 'int', min: 1, max: 64, default: 2,
        showIf: s => s.detect.threshold === 'topN', help: 'Smear exactly this many moves: the fastest ones.' },
      { key: 'detect.arcs', label: 'Curved paths', type: 'toggle', default: true,
        help: 'Detect rotations (sword swings, punches, kicks) and draw their smears along arcs around the joint, not straight lines.' },
      { key: 'detect.minMove', label: 'Ignore moves under', type: 'range', min: 0, max: 16, step: 0.5, default: 4, unit: 'px',
        help: 'Moves shorter than this are never smeared, whatever the other settings.' },
      { key: 'detect.minPixels', label: 'Ignore changes under', type: 'int', min: 1, max: 1000, default: 4, unit: 'px',
        help: 'Ignore frames where fewer pixels than this move (blinks, small sparkles).' },
      { key: 'detect.lockStatic', label: 'Keep unchanged pixels still', type: 'toggle', default: true,
        help: 'Pixels identical in both frames are treated as not moving, so only the parts that actually moved get smeared.' },
      { key: 'detect.colorTolerance', label: 'Color tolerance', type: 'range', min: 0, max: 64, step: 1, default: 0, advanced: true,
        help: 'Colors this close count as "unchanged". Raise it for sprites with noise or slight color shifts between frames.' },
      { key: 'detect.blockSize', label: 'Block size', type: 'int', min: 0, max: 32, default: 0, unit: 'px', advanced: true,
        showIf: s => s.detect.method === 'parts' || s.detect.method === 'auto',
        help: 'Size of the pieces tracked by block matching (0 = automatic). Smaller follows fine detail but is noisier.' },
      { key: 'detect.searchRadius', label: 'Search radius', type: 'int', min: 0, max: 512, default: 0, unit: 'px', advanced: true,
        showIf: s => s.detect.method === 'parts' || s.detect.method === 'auto',
        help: 'Farthest a piece can move between frames (0 = automatic, about 60% of the frame size).' },
      { key: 'detect.smoothing', label: 'Smooth directions', type: 'toggle', default: true, advanced: true,
        showIf: s => s.detect.method === 'parts' || s.detect.method === 'auto',
        help: 'Removes stray motion vectors by comparing each piece with its neighbours.' },
      { key: 'detect.minConfidence', label: 'Match confidence', type: 'range', min: 0, max: 1, step: 0.05, default: 0.45, advanced: true,
        showIf: s => s.detect.method === 'parts' || s.detect.method === 'auto',
        help: 'Pieces whose best match is worse than this use the whole changed area\'s motion instead.' },
    ],
  },
  {
    id: 'smear', title: 'Stretch smear', open: true, toggleKey: 'smear.enabled',
    help: 'The classic smear: the moving part is stretched back along its path, so a fast move reads as one continuous motion.',
    fields: [
      { key: 'smear.enabled', label: 'Enabled', type: 'toggle', default: true, hidden: true },
      { key: 'smear.applyTo', label: 'Apply to', type: 'select', default: 'both', options: APPLY_TO,
        help: 'Which frames get this effect: new in-betweens, the frame right after the fast move, or both.' },
      { key: 'smear.length', label: 'Length', type: 'range', min: 0, max: 2, step: 0.05, default: 1,
        help: 'Trail length relative to the distance moved (1 = back to the previous position). Multiplied by Intensity.' },
      { key: 'smear.elongation', label: 'Stretch ↔ sweep', type: 'range', min: 0, max: 1, step: 0.05, default: 0.7,
        help: '1 = the shape is stretched, keeping its color bands. 0 = a solid sweep where the front colors streak back.' },
      { key: 'smear.direction', label: 'Direction', type: 'select', default: 'behind',
        options: [{ value: 'behind', label: 'Trail behind' }, { value: 'ahead', label: 'Reach ahead' }, { value: 'both', label: 'Both ways' }],
        help: '"Reach ahead" stretches toward where the sprite is going (only visible on in-betweens).' },
      { key: 'smear.taper', label: 'Taper', type: 'range', min: 0, max: 1, step: 0.05, default: 0.45,
        help: 'Narrows the trail toward its end. 0 = straight-sided, 1 = comes to a point.' },
      { key: 'smear.jitter', label: 'Ragged ends', type: 'range', min: 0, max: 1, step: 0.05, default: 0.35,
        help: 'Randomly shortens each row of the trail for a dry-brush, streaky end.' },
      { key: 'smear.fade', label: 'Fade out', type: 'range', min: 0, max: 1, step: 0.05, default: 0.3,
        help: 'How much of the tail dissolves away. ' + DITHER_HELP },
      { key: 'smear.color', label: 'Color', type: 'select', default: 'source',
        options: [
          { value: 'source', label: 'Sprite colors' },
          { value: 'darken', label: 'Darken toward tail' },
          { value: 'lighten', label: 'Lighten toward tail' },
          { value: 'flat', label: 'Single average color' },
          { value: 'custom', label: 'Custom color' },
        ],
        help: 'Darken and lighten step through the palette, so the trail never uses a color outside it.' },
      { key: 'smear.colorSteps', label: 'Shade steps', type: 'int', min: 1, max: 6, default: 1,
        showIf: s => s.smear.color === 'darken' || s.smear.color === 'lighten', help: 'How many palette shades the trail moves through by the tail.' },
      { key: 'smear.customColor', label: 'Custom color', type: 'color', default: '#ffffff',
        showIf: s => s.smear.color === 'custom', help: 'Trail color (snapped to the palette when Palette lock is on).' },
      { key: 'smear.layer', label: 'Draw', type: 'select', default: 'behind',
        options: [{ value: 'behind', label: 'Behind the sprite' }, { value: 'front', label: 'In front of the sprite' }],
        help: 'Behind keeps the sprite\'s silhouette crisp; in front gives a heavier, more blurred look.' },
    ],
  },
  {
    id: 'multiples', title: 'Multiples', open: false, toggleKey: 'multiples.enabled',
    help: 'Extra copies of the moving part spaced along its path, the "many legs" cartoon effect.',
    fields: [
      { key: 'multiples.enabled', label: 'Enabled', type: 'toggle', default: false, hidden: true },
      { key: 'multiples.applyTo', label: 'Apply to', type: 'select', default: 'both', options: APPLY_TO, help: 'Which frames get copies.' },
      { key: 'multiples.count', label: 'Copies', type: 'int', min: 1, max: 8, default: 2, help: 'Number of copies.' },
      { key: 'multiples.spread', label: 'Spread', type: 'range', min: 0.1, max: 2, step: 0.05, default: 1,
        help: 'How far back the copies reach (1 = the farthest copy sits at the previous position). Multiplied by Intensity.' },
      { key: 'multiples.scope', label: 'Copy', type: 'select', default: 'moving',
        options: [{ value: 'moving', label: 'Moving parts only' }, { value: 'whole', label: 'Whole sprite' }],
        help: '"Moving parts" copies only the limb or object that moved.' },
      { key: 'multiples.style', label: 'Style', type: 'select', default: 'full',
        options: [{ value: 'full', label: 'Full color' }, { value: 'silhouette', label: 'Solid silhouette' }, { value: 'outline', label: 'Outline only' }],
        help: 'How each copy is drawn.' },
      { key: 'multiples.darken', label: 'Darken per copy', type: 'int', min: 0, max: 4, default: 1,
        showIf: s => s.multiples.style === 'full', help: 'Each copy is this many palette shades darker than the one in front of it.' },
      { key: 'multiples.color', label: 'Color', type: 'color', default: '#3b2f5c',
        showIf: s => s.multiples.style !== 'full', help: 'Color for silhouettes and outlines.' },
      { key: 'multiples.fade', label: 'Fade', type: 'range', min: 0, max: 1, step: 0.05, default: 0.4,
        help: 'Farther copies dissolve more. ' + DITHER_HELP },
    ],
  },
  {
    id: 'lines', title: 'Motion lines', open: false, toggleKey: 'lines.enabled',
    help: 'Thin speed lines trailing behind the moving part.',
    fields: [
      { key: 'lines.enabled', label: 'Enabled', type: 'toggle', default: false, hidden: true },
      { key: 'lines.applyTo', label: 'Apply to', type: 'select', default: 'both', options: APPLY_TO, help: 'Which frames get speed lines.' },
      { key: 'lines.count', label: 'Lines', type: 'int', min: 1, max: 24, default: 3, help: 'Maximum number of lines.' },
      { key: 'lines.spacing', label: 'Spacing', type: 'int', min: 1, max: 16, default: 3, unit: 'px', help: 'Minimum distance between lines.' },
      { key: 'lines.length', label: 'Length', type: 'range', min: 0.1, max: 3, step: 0.05, default: 0.9,
        help: 'Line length relative to the distance moved. Multiplied by Intensity.' },
      { key: 'lines.minLength', label: 'Min length', type: 'int', min: 1, max: 64, default: 3, unit: 'px', help: 'Lines are never shorter than this.' },
      { key: 'lines.gap', label: 'Gap from sprite', type: 'int', min: 0, max: 16, default: 1, unit: 'px', help: 'Empty space between the sprite and where the lines start.' },
      { key: 'lines.jitter', label: 'Randomness', type: 'range', min: 0, max: 1, step: 0.05, default: 0.4, help: 'Varies line length and start position.' },
      { key: 'lines.thickness', label: 'Thickness', type: 'int', min: 1, max: 4, default: 1, unit: 'px', help: 'Line thickness.' },
      { key: 'lines.color', label: 'Color', type: 'select', default: 'source',
        options: [
          { value: 'source', label: 'Sprite color' },
          { value: 'darkest', label: 'Darkest palette color' },
          { value: 'lightest', label: 'Lightest palette color' },
          { value: 'custom', label: 'Custom' },
        ], help: 'Line color. "Sprite color" uses the color of the edge the line comes from.' },
      { key: 'lines.customColor', label: 'Custom color', type: 'color', default: '#ffffff',
        showIf: s => s.lines.color === 'custom', help: 'Line color (snapped to the palette when Palette lock is on).' },
      { key: 'lines.fade', label: 'Fade out', type: 'range', min: 0, max: 1, step: 0.05, default: 0.5, help: 'How much of each line dissolves toward its end.' },
      { key: 'lines.follow', label: 'Direction', type: 'select', default: 'local',
        options: [{ value: 'local', label: 'Follow each part' }, { value: 'average', label: 'All parallel' }],
        help: '"Follow each part" bends lines with swings and arcs; "All parallel" uses the average direction.' },
    ],
  },
  {
    id: 'ghosts', title: 'Afterimages', open: false, toggleKey: 'ghosts.enabled',
    help: 'Echoes of the actual previous frames left behind, like a dash or teleport effect.',
    fields: [
      { key: 'ghosts.enabled', label: 'Enabled', type: 'toggle', default: false, hidden: true },
      { key: 'ghosts.applyTo', label: 'Apply to', type: 'select', default: 'both', options: APPLY_TO, help: 'Which frames get afterimages.' },
      { key: 'ghosts.count', label: 'Echoes', type: 'int', min: 1, max: 6, default: 2, help: 'How many previous frames to echo.' },
      { key: 'ghosts.scope', label: 'Echo', type: 'select', default: 'moving',
        options: [{ value: 'moving', label: 'Changed parts only' }, { value: 'whole', label: 'Whole sprite' }], help: 'Echo only what moved, or the entire previous pose.' },
      { key: 'ghosts.style', label: 'Style', type: 'select', default: 'tint',
        options: [{ value: 'full', label: 'Full color (darkened)' }, { value: 'tint', label: 'Tinted' }, { value: 'silhouette', label: 'Solid silhouette' }],
        help: 'How each echo is colored.' },
      { key: 'ghosts.darken', label: 'Darken per echo', type: 'int', min: 0, max: 4, default: 1,
        showIf: s => s.ghosts.style === 'full', help: 'Palette shades darker per echo.' },
      { key: 'ghosts.color', label: 'Tint color', type: 'color', default: '#5fcde4',
        showIf: s => s.ghosts.style !== 'full', help: 'Tint / silhouette color (snapped to the palette when Palette lock is on).' },
      { key: 'ghosts.tintAmount', label: 'Tint amount', type: 'range', min: 0, max: 1, step: 0.05, default: 0.6,
        showIf: s => s.ghosts.style === 'tint', help: 'How strongly echoes are pushed toward the tint color.' },
      { key: 'ghosts.fade', label: 'Fade', type: 'range', min: 0, max: 1, step: 0.05, default: 0.5, help: 'Older echoes dissolve more. ' + DITHER_HELP },
    ],
  },
  {
    id: 'palette', title: 'Palette', open: false,
    help: 'Palette lock snaps every generated pixel to a palette, so the smears always match your art.',
    fields: [
      { key: 'palette.lock', label: 'Palette lock', type: 'toggle', default: true,
        help: 'Every generated pixel uses a color from the palette. The palette is read from your sprite, or you can load a palette file.' },
      { key: 'palette.metric', label: 'Color matching', type: 'select', default: 'oklab',
        options: [{ value: 'oklab', label: 'Perceptual (OKLab)' }, { value: 'rgb', label: 'Plain RGB' }],
        help: 'How the closest palette color is chosen. Perceptual matches what your eye sees.' },
      { key: 'palette.maxColors', label: 'Max colors', type: 'int', min: 2, max: 256, default: 256, advanced: true,
        help: 'If the sprite has more colors than this, the palette is reduced (median cut).' },
      { key: 'palette.dither', label: 'Dither pattern', type: 'select', default: 'bayer4',
        options: [
          { value: 'bayer2', label: 'Bayer 2×2' }, { value: 'bayer4', label: 'Bayer 4×4' },
          { value: 'bayer8', label: 'Bayer 8×8' }, { value: 'checker', label: 'Checkerboard' }, { value: 'noise', label: 'Random noise' },
        ],
        help: 'Pattern used for every fade.' },
    ],
  },
  {
    id: 'output', title: 'In-betweens & output', open: false,
    help: 'What the inserted frames look like underneath the effects, how long they last, and the canvas size.',
    fields: [
      { key: 'output.base', label: 'In-between pose', type: 'select', default: 'interpolate',
        options: [
          { value: 'interpolate', label: 'Moved partway (interpolated)' },
          { value: 'none', label: 'Smear only (no pose)' },
          { value: 'next', label: 'Next frame\'s pose' },
          { value: 'previous', label: 'Previous frame\'s pose' },
        ],
        help: 'What sits under the smear on an inserted frame. "Smear only" makes the moving part pure smear, the most traditional look.' },
      { key: 'output.timing', label: 'In-between time', type: 'select', default: 'split',
        options: [
          { value: 'split', label: 'Borrow from previous frame' },
          { value: 'fixed', label: 'Fixed duration' },
          { value: 'match', label: 'Same as previous frame' },
        ],
        help: '"Borrow" shortens the previous frame so the animation\'s total length stays the same.' },
      { key: 'output.splitFraction', label: 'Borrow', type: 'range', min: 0.1, max: 0.9, step: 0.05, default: 0.5,
        showIf: s => s.output.timing === 'split', help: 'Share of the previous frame\'s time given to the in-betweens.' },
      { key: 'output.fixedMs', label: 'Duration', type: 'int', min: 10, max: 2000, default: 40, unit: 'ms',
        showIf: s => s.output.timing === 'fixed', help: 'Duration of each in-between frame.' },
      { key: 'output.margin', label: 'Extra canvas', type: 'int', min: 0, max: 256, default: 0, unit: 'px',
        help: 'Adds empty space around every frame so smears are not cut off at the frame edge.' },
      { key: 'output.seed', label: 'Random seed', type: 'int', min: 0, max: 999999, default: 1, advanced: true,
        help: 'Change for a different random pattern in ragged ends, lines and noise dither. Same seed = same result.' },
    ],
  },
];

export const EXPORT_FIELDS = [
  { key: 'export.columns', label: 'Sheet columns', type: 'int', min: 0, max: 512, default: 0,
    help: '0 = keep the source sheet\'s column count (or one row for GIFs and separate files).' },
  { key: 'export.padding', label: 'Padding', type: 'int', min: 0, max: 64, default: 0, unit: 'px', help: 'Empty border around each frame on the sheet.' },
  { key: 'export.json', label: 'Data file', type: 'select', default: 'hash',
    options: [{ value: 'hash', label: 'JSON (Aseprite hash)' }, { value: 'array', label: 'JSON (Aseprite array)' }, { value: 'none', label: 'None' }],
    help: 'Frame rectangles and durations, in the same JSON layout Aseprite exports. Most engines and importers read it.' },
  { key: 'export.gifScale', label: 'GIF scale', type: 'int', min: 1, max: 16, default: 4, unit: '×', help: 'Upscale factor for GIF export (nearest-neighbour).' },
  { key: 'export.gifBackground', label: 'GIF background', type: 'select', default: 'transparent',
    options: [{ value: 'transparent', label: 'Transparent' }, { value: 'color', label: 'Solid color' }], help: 'GIF backdrop.' },
  { key: 'export.gifColor', label: 'Background color', type: 'color', default: '#222034',
    showIf: s => s.export.gifBackground === 'color', help: 'Solid GIF background color.' },
];

export const ALL_FIELDS = [
  ...INPUT_SECTIONS.flatMap(s => s.fields),
  ...SMEAR_SECTIONS.flatMap(s => s.fields),
  ...EXPORT_FIELDS,
];

export const FIELD_BY_KEY = Object.fromEntries(ALL_FIELDS.map(f => [f.key, f]));

export function getPath(obj, key) {
  return key.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

export function setPath(obj, key, value) {
  const parts = key.split('.');
  let o = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    if (typeof o[parts[i]] !== 'object' || o[parts[i]] === null) o[parts[i]] = {};
    o = o[parts[i]];
  }
  o[parts[parts.length - 1]] = value;
}

export function defaultSettings() {
  const s = {};
  for (const f of ALL_FIELDS) setPath(s, f.key, f.default);
  return s;
}

/** Coerce a raw value (string from CLI / input) to the field's type and clamp it. */
export function coerce(field, value) {
  switch (field.type) {
    case 'toggle':
      if (typeof value === 'string') return !/^(0|false|off|no)$/i.test(value.trim());
      return !!value;
    case 'int': {
      let v = Math.round(Number(value));
      if (!Number.isFinite(v)) v = field.default;
      return Math.min(field.max ?? Infinity, Math.max(field.min ?? -Infinity, v));
    }
    case 'range': {
      let v = Number(value);
      if (!Number.isFinite(v)) v = field.default;
      return Math.min(field.max ?? Infinity, Math.max(field.min ?? -Infinity, v));
    }
    case 'select': {
      const ok = field.options.some(o => o.value === value);
      return ok ? value : field.default;
    }
    case 'color': {
      const m = /^#?([0-9a-f]{6})$/i.exec(String(value).trim());
      return m ? '#' + m[1].toLowerCase() : field.default;
    }
    default:
      return value;
  }
}

/** Defaults ← preset ← user values, every known key validated. Unknown keys are dropped. */
export function normalizeSettings(...layers) {
  const s = defaultSettings();
  for (const layer of layers) {
    if (!layer) continue;
    for (const f of ALL_FIELDS) {
      const v = getPath(layer, f.key);
      if (v !== undefined) setPath(s, f.key, coerce(f, v));
    }
  }
  return s;
}

/** Flatten a nested settings object to { 'a.b': v } using only known keys. */
export function flatten(settings) {
  const out = {};
  for (const f of ALL_FIELDS) {
    const v = getPath(settings, f.key);
    if (v !== undefined) out[f.key] = v;
  }
  return out;
}

export function unflatten(flat) {
  const s = {};
  for (const [k, v] of Object.entries(flat)) setPath(s, k, v);
  return s;
}

// Built-in presets: partial settings applied on top of defaults (only smear-related keys).
export const PRESETS = [
  { id: 'balanced', name: 'Balanced', description: 'Stretch smear on in-betweens and the next frame.', values: {} },
  { id: 'subtle', name: 'Subtle', description: 'Short, soft smears only on clearly fast moves.',
    values: { quick: { intensity: 0.65 }, detect: { sensitivity: 0.35 }, smear: { fade: 0.5, jitter: 0.25, taper: 0.55 } } },
  { id: 'snappy', name: 'Snappy action', description: 'Long stretched smears plus a few speed lines.',
    values: { quick: { intensity: 1.15 }, detect: { sensitivity: 0.6 }, smear: { elongation: 0.85, taper: 0.6, fade: 0.2 },
      lines: { enabled: true, count: 3, length: 0.7, applyTo: 'destination' } } },
  { id: 'cartoon', name: 'Cartoon multiples', description: 'Classic repeated limbs, no stretch.',
    values: { smear: { enabled: false }, multiples: { enabled: true, count: 3, style: 'full', fade: 0.3, darken: 0, spread: 1.2 }, output: { base: 'interpolate' } } },
  { id: 'slash', name: 'Weapon slash', description: 'Bright, tapered swoosh behind swinging parts.',
    values: { detect: { method: 'parts' }, smear: { color: 'custom', customColor: '#ffffff', elongation: 0.3, taper: 0.85, jitter: 0.2, fade: 0.35, layer: 'behind' } } },
  { id: 'speedlines', name: 'Speed lines', description: 'Only motion lines, frames left untouched otherwise.',
    values: { smear: { enabled: false }, lines: { enabled: true, count: 5, spacing: 2, length: 1.2, applyTo: 'both' }, output: { mode: 'paint' } } },
  { id: 'dash', name: 'Ghost dash', description: 'Tinted afterimages of previous frames.',
    values: { smear: { enabled: false }, ghosts: { enabled: true, count: 3, style: 'tint', scope: 'whole', fade: 0.45 }, output: { mode: 'paint' } } },
  { id: 'traditional', name: 'Traditional smear frame', description: 'In-betweens where the moving part is pure smear.',
    values: { output: { base: 'none', inbetweens: 1 }, smear: { direction: 'both', elongation: 0.9, taper: 0.5, fade: 0.15 } } },
];

/** Keys a preset is allowed to change (everything except input slicing/timing and export). */
export function isPresetKey(key) {
  return !key.startsWith('input.') && !key.startsWith('export.');
}

export function applyPreset(current, preset) {
  const base = defaultSettings();
  const presetSettings = normalizeSettings(preset.values);
  const out = normalizeSettings(current);
  for (const f of ALL_FIELDS) {
    if (!isPresetKey(f.key)) continue;
    const pv = getPath(preset.values, f.key);
    setPath(out, f.key, pv !== undefined ? getPath(presetSettings, f.key) : getPath(base, f.key));
  }
  return out;
}
