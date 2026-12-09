// xcolor-style color expressions -> CSS colors, with a night-mode variant (lightness mirrored, hue kept).
const NAMED = {
  black: [0, 0, 0], white: [255, 255, 255], red: [255, 0, 0], green: [0, 255, 0], blue: [0, 0, 255],
  cyan: [0, 255, 255], magenta: [255, 0, 255], yellow: [255, 255, 0], gray: [128, 128, 128],
  darkgray: [64, 64, 64], lightgray: [191, 191, 191], brown: [191, 128, 64], lime: [191, 255, 0],
  olive: [128, 128, 0], orange: [255, 128, 0], pink: [255, 191, 191], purple: [191, 0, 64], teal: [0, 128, 128],
  violet: [128, 0, 128],
  // common dvipsnames
  ForestGreen: [0, 155, 85], RoyalBlue: [0, 113, 188], BrickRed: [182, 50, 28], NavyBlue: [0, 110, 184],
  Maroon: [175, 50, 53], OliveGreen: [60, 128, 49], RedOrange: [242, 96, 53], Plum: [146, 38, 143],
  Orchid: [175, 114, 176], Cerulean: [0, 162, 227], Emerald: [0, 169, 157], Gray: [148, 150, 152],
  Mahogany: [169, 52, 31], MidnightBlue: [0, 103, 149], Orange: [245, 128, 37], Purple: [153, 71, 155],
  Red: [237, 27, 35], Blue: [45, 47, 146], Green: [0, 166, 79], Black: [0, 0, 0], Goldenrod: [255, 223, 66],
  Bittersweet: [192, 79, 22], Periwinkle: [123, 144, 210], Sepia: [103, 24, 0], Tan: [218, 157, 118],
  TealBlue: [0, 174, 179], Turquoise: [0, 180, 206], DarkOrchid: [164, 83, 138], BlueViolet: [71, 57, 146],
  Rhodamine: [239, 85, 159], RubineRed: [237, 1, 125], Salmon: [246, 146, 137], SeaGreen: [63, 188, 157],
  SkyBlue: [70, 197, 221], SpringGreen: [198, 220, 103], Thistle: [216, 131, 183], Aquamarine: [0, 181, 190],
  CadetBlue: [116, 114, 154], CornflowerBlue: [65, 176, 228], JungleGreen: [0, 169, 154], LimeGreen: [141, 199, 62],
  Magenta: [236, 0, 140], Melon: [248, 158, 123], Mulberry: [169, 60, 147], PineGreen: [0, 139, 114],
  ProcessBlue: [0, 176, 240], RawSienna: [151, 64, 6], RedViolet: [161, 36, 107], Fuchsia: [140, 54, 140],
  WildStrawberry: [238, 41, 103], Dandelion: [253, 188, 66], Apricot: [251, 185, 130], Peach: [247, 150, 90],
  Lavender: [244, 158, 196], DarkGray: [64, 64, 64], LightGray: [191, 191, 191],
};

function hexRgb(h) {
  h = h.replace(/^#/, '');
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  const n = parseInt(h, 16);
  return Number.isFinite(n) && h.length === 6 ? [(n >> 16) & 255, (n >> 8) & 255, n & 255] : null;
}
function fromModel(model, spec) {
  const nums = spec.split(/[,\s]+/).filter(Boolean).map(Number);
  switch (model) {
    case 'HTML': return hexRgb(spec.trim());
    case 'rgb': return nums.length === 3 ? nums.map((x) => Math.round(x * 255)) : null;
    case 'RGB': return nums.length === 3 ? nums.map((x) => Math.round(x)) : null;
    case 'gray': return nums.length === 1 ? [0, 0, 0].map(() => Math.round(nums[0] * 255)) : null;
    case 'Gray': return nums.length === 1 ? [0, 0, 0].map(() => Math.round(nums[0] * 255 / 15)) : null;
    case 'cmyk': { if (nums.length !== 4) return null; const [c, m, y, k] = nums; return [c, m, y].map((x) => Math.round(255 * (1 - x) * (1 - k))); }
    case 'cmy': return nums.length === 3 ? nums.map((x) => Math.round(255 * (1 - x))) : null;
    default: return null;
  }
}

// Resolve "red!50!black", "blue!30", "accent" (user \definecolor), "-red" (complement).
export function resolveRgb(expr, defs = {}, depth = 0) {
  if (depth > 8) return null;
  if (typeof expr === 'object' && expr) return fromModel(expr.model, expr.spec);
  let s = String(expr || '').trim();
  let complement = false;
  if (s.startsWith('-')) { complement = true; s = s.slice(1); }
  const parts = s.split('!');
  const base = (name) => {
    name = name.trim();
    if (defs[name]) { const d = defs[name]; return d.model === 'xcolor' || d.model === 'named' ? resolveRgb(d.spec, defs, depth + 1) : fromModel(d.model, d.spec); }
    if (NAMED[name]) return NAMED[name];
    const lc = Object.keys(NAMED).find((k) => k.toLowerCase() === name.toLowerCase());
    return lc ? NAMED[lc] : null;
  };
  let cur = base(parts[0]);
  if (!cur) return null;
  for (let i = 1; i < parts.length; i += 2) {
    const p = Math.max(0, Math.min(100, parseFloat(parts[i]))) / 100;
    const other = parts[i + 1] !== undefined ? base(parts[i + 1]) : [255, 255, 255];
    if (!other || !Number.isFinite(p)) return null;
    cur = cur.map((x, k) => Math.round(x * p + other[k] * (1 - p)));
  }
  if (complement) cur = cur.map((x) => 255 - x);
  return cur;
}

function rgbToHsl([r, g, b]) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  let h = 0, s = 0; const l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h /= 6;
  }
  return [h * 360, s * 100, l * 100];
}

export function cssColor(expr, defs) {
  const rgb = resolveRgb(expr, defs);
  if (!rgb) return null;
  const [h, s, l] = rgbToHsl(rgb);
  const light = `rgb(${rgb.join(', ')})`;
  // night: mirror lightness so dark ink becomes light ink, keep hue, soften saturation a little
  const nl = l < 50 ? Math.min(92, 100 - l * 0.75) : Math.max(l * 0.9, 60);
  const night = `hsl(${h.toFixed(0)}, ${(s * 0.85).toFixed(0)}%, ${nl.toFixed(0)}%)`;
  const bl = l > 50 ? Math.max(10, (100 - l) * 0.9 + 10) : l;
  const nightBg = `hsl(${h.toFixed(0)}, ${(s * 0.6).toFixed(0)}%, ${bl.toFixed(0)}%)`;
  return { light, night, nightBg, isInk: l < 12 && s < 20 };
}
