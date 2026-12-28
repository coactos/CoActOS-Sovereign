#!/usr/bin/env node
/**
 * Brand assets: one icon in, every platform size out.
 *
 * Sources (tracked, in `mobile/assets/`):
 *   icon.png       1024x1024, opaque  — the app icon (gradient border + mark)
 *   icon-mark.png  1024x1024, alpha   — the mark alone: Android adaptive foreground + splash
 *   icon-512.png   512x512, opaque    — the store-listing icon (Play Console wants 512)
 *
 * `android/` and `ios/` are generated (`cap add …`) and gitignored, so the platform sizes are
 * written by this script on every sync:
 *
 *   android/…/mipmap-{mdpi..xxxhdpi}/ic_launcher.png             48…192   legacy launcher icon
 *   android/…/mipmap-{mdpi..xxxhdpi}/ic_launcher_round.png       48…192   round launchers
 *   android/…/mipmap-{mdpi..xxxhdpi}/ic_launcher_foreground.png  108…432  108dp adaptive layer
 *   android/…/drawable-{mdpi..xxxhdpi}/ic_stat_news.png         24…96    white mark, for notifications
 *   android/…/drawable{,-port-*,-land-*}/splash.png             white + mark launch background
 *   android/…/values/ic_launcher_background.xml                 adaptive background colour
 *   android/…/mipmap-anydpi-v26/ic_launcher{,_round}.xml        adaptive icon wiring
 *   ios/…/AppIcon.appiconset/AppIcon-512@2x.png                 1024       single-size AppIcon
 *   ios/…/Splash.imageset/splash-2732x2732{,-1,-2}.png          2732       launch image
 *
 * `--assets` additionally refreshes the tracked derivatives that are not part of the native
 * build: `mobile/assets/{favicon,android-icon-*,splash-icon}.png`, `landing/{favicon,icon}.png`
 * and the Play listing graphics in `store/`. Run `node scripts/patch-icons.mjs --assets` after
 * replacing the logo.
 *
 * Pure Node + zlib — no sips (macOS-only) and no sharp — so it runs on the Linux CI runner too.
 * Sizes mirror the Capacitor 8 template the res/ trees were created from; the Android adaptive
 * icon is a 108dp layer whose 72dp centre is visible and whose 66dp centre is the safe zone.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..'); // device-shell/
const REPO = resolve(ROOT, '..');
const ASSETS = join(REPO, 'mobile', 'assets');
const ANDROID_RES = join(ROOT, 'android', 'app', 'src', 'main', 'res');
const IOS_APP = join(ROOT, 'ios', 'App', 'App');
const STORE = join(REPO, 'store');
const LANDING = join(REPO, 'landing');
const WRITE_ASSETS = process.argv.includes('--assets');

// ── PNG codec (8-bit RGBA in memory) ────────────────────────────────────────────────────────

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

function decodePng(buf) {
  if (buf.length < 8 || !buf.subarray(0, 8).equals(PNG_SIG)) throw new Error('not a PNG file');
  let ihdr = null;
  let plte = null;
  let trns = null;
  const idat = [];
  for (let off = 8; off + 8 <= buf.length; ) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('latin1', off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    off += 12 + len;
    if (type === 'IHDR') {
      ihdr = {
        width: data.readUInt32BE(0),
        height: data.readUInt32BE(4),
        depth: data[8],
        colorType: data[9],
        interlace: data[12],
      };
    } else if (type === 'PLTE') plte = data;
    else if (type === 'tRNS') trns = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
  }
  if (!ihdr) throw new Error('PNG has no IHDR');
  const { width, height, depth, colorType, interlace } = ihdr;
  if (interlace) throw new Error('interlaced PNG — export the logo non-interlaced');
  if (depth !== 8 && depth !== 16) throw new Error(`PNG bit depth ${depth} — export 8-bit`);
  if (!(colorType in CHANNELS)) throw new Error(`PNG colour type ${colorType}`);
  if (colorType === 3 && !plte) throw new Error('palette PNG without a PLTE chunk');

  const channels = CHANNELS[colorType];
  const bps = depth / 8; // bytes per sample
  const bpp = channels * bps;
  const stride = width * bpp;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  if (raw.length < (stride + 1) * height) throw new Error('PNG pixel data is truncated');
  const lines = Buffer.alloc(stride * height);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[(stride + 1) * y];
    const row = raw.subarray((stride + 1) * y + 1, (stride + 1) * y + 1 + stride);
    const cur = lines.subarray(y * stride, (y + 1) * stride);
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? cur[x - bpp] : 0;
      const b = prev[x];
      const c = x >= bpp ? prev[x - bpp] : 0;
      let add;
      if (filter === 0) add = 0;
      else if (filter === 1) add = a;
      else if (filter === 2) add = b;
      else if (filter === 3) add = (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        add = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      } else throw new Error(`bad PNG filter ${filter} on row ${y}`);
      cur[x] = (row[x] + add) & 0xff;
    }
    prev = cur;
  }

  const data = Buffer.alloc(width * height * 4);
  const sample = (y, i) => (bps === 2 ? lines[y * stride + i * 2] : lines[y * stride + i]); // 16-bit → high byte
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      const s = x * channels;
      if (colorType === 6) {
        data[o] = sample(y, s);
        data[o + 1] = sample(y, s + 1);
        data[o + 2] = sample(y, s + 2);
        data[o + 3] = sample(y, s + 3);
      } else if (colorType === 2) {
        data[o] = sample(y, s);
        data[o + 1] = sample(y, s + 1);
        data[o + 2] = sample(y, s + 2);
        data[o + 3] = 255;
      } else if (colorType === 0 || colorType === 4) {
        const v = sample(y, s);
        data[o] = v;
        data[o + 1] = v;
        data[o + 2] = v;
        data[o + 3] = colorType === 4 ? sample(y, s + 1) : 255;
      } else {
        const idx = sample(y, s);
        data[o] = plte[idx * 3];
        data[o + 1] = plte[idx * 3 + 1];
        data[o + 2] = plte[idx * 3 + 2];
        data[o + 3] = trns && idx < trns.length ? trns[idx] : 255;
      }
    }
  }
  return { width, height, data };
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}

/** `alpha: false` writes an RGB PNG — what the App Store and Play want for a 1024/512 icon. */
function encodePng(image, { alpha = true } = {}) {
  const { width, height, data } = image;
  const ch = alpha ? 4 : 3;
  const stride = width * ch;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    let o = y * (stride + 1);
    raw[o++] = 0; // filter: none
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      raw[o++] = data[i];
      raw[o++] = data[i + 1];
      raw[o++] = data[i + 2];
      if (alpha) raw[o++] = data[i + 3];
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = alpha ? 6 : 2;
  return Buffer.concat([
    PNG_SIG,
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// ── Image operations (straight alpha RGBA in, straight alpha RGBA out) ───────────────────────

const canvas = (width, height, fill = [0, 0, 0, 0]) => {
  const image = { width, height, data: Buffer.alloc(width * height * 4) };
  if (fill[3] !== 0) {
    for (let i = 0; i < image.data.length; i += 4) {
      image.data[i] = fill[0];
      image.data[i + 1] = fill[1];
      image.data[i + 2] = fill[2];
      image.data[i + 3] = fill[3];
    }
  }
  return image;
};

/** Bounding box of pixels that are not fully transparent (the mark usually has a margin). */
function alphaBounds(image) {
  const { width, height, data } = image;
  let x0 = width;
  let y0 = height;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] > 8) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  if (x1 < 0) throw new Error('image is fully transparent');
  return { x: x0, y: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 };
}

function crop(image, box) {
  const out = canvas(box.width, box.height);
  for (let y = 0; y < box.height; y++) {
    const from = ((box.y + y) * image.width + box.x) * 4;
    image.data.copy(out.data, y * box.width * 4, from, from + box.width * 4);
  }
  return out;
}

/** Coverage weights for one axis: how far each destination pixel's source range overlaps. */
function axisWeights(srcLen, dstLen) {
  const scale = srcLen / dstLen;
  const out = [];
  for (let i = 0; i < dstLen; i++) {
    const start = i * scale;
    const end = Math.min((i + 1) * scale, srcLen);
    const idx = [];
    const weight = [];
    for (let s = Math.floor(start); s < Math.ceil(end); s++) {
      const overlap = Math.min(end, s + 1) - Math.max(start, s);
      if (overlap > 0) {
        idx.push(s);
        weight.push(overlap / scale); // sums to 1
      }
    }
    out.push({ idx, weight });
  }
  return out;
}

/**
 * Area-average resample — a box filter, done separably and premultiplied so transparent edges
 * do not pick up dark fringes. Downscaling only in practice; upscaling degenerates to nearest.
 */
function resize(src, dstW, dstH) {
  const { width: sw, height: sh, data } = src;
  const xs = axisWeights(sw, dstW);
  const tmp = new Float64Array(dstW * sh * 4);
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < dstW; x++) {
      const { idx, weight } = xs[x];
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let k = 0; k < idx.length; k++) {
        const i = (y * sw + idx[k]) * 4;
        const al = (data[i + 3] / 255) * weight[k];
        r += data[i] * al;
        g += data[i + 1] * al;
        b += data[i + 2] * al;
        a += al;
      }
      const o = (y * dstW + x) * 4;
      tmp[o] = r;
      tmp[o + 1] = g;
      tmp[o + 2] = b;
      tmp[o + 3] = a;
    }
  }
  const ys = axisWeights(sh, dstH);
  const out = canvas(dstW, dstH);
  for (let y = 0; y < dstH; y++) {
    const { idx, weight } = ys[y];
    for (let x = 0; x < dstW; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let k = 0; k < idx.length; k++) {
        const i = (idx[k] * dstW + x) * 4;
        r += tmp[i] * weight[k];
        g += tmp[i + 1] * weight[k];
        b += tmp[i + 2] * weight[k];
        a += tmp[i + 3] * weight[k];
      }
      const o = (y * dstW + x) * 4;
      const av = Math.min(1, Math.max(0, a));
      if (av > 0) {
        out.data[o] = Math.min(255, Math.round(r / av));
        out.data[o + 1] = Math.min(255, Math.round(g / av));
        out.data[o + 2] = Math.min(255, Math.round(b / av));
      }
      out.data[o + 3] = Math.round(av * 255);
    }
  }
  return out;
}

/** Composite `src` over `dst` at (dx, dy), in place. */
function drawOver(dst, src, dx, dy) {
  for (let y = 0; y < src.height; y++) {
    const ty = y + dy;
    if (ty < 0 || ty >= dst.height) continue;
    for (let x = 0; x < src.width; x++) {
      const tx = x + dx;
      if (tx < 0 || tx >= dst.width) continue;
      const s = (y * src.width + x) * 4;
      const sa = src.data[s + 3] / 255;
      if (sa === 0) continue;
      const d = (ty * dst.width + tx) * 4;
      const da = dst.data[d + 3] / 255;
      const oa = sa + da * (1 - sa);
      for (let c = 0; c < 3; c++) {
        const sc = src.data[s + c];
        const dc = dst.data[d + c];
        dst.data[d + c] = Math.round((sc * sa + dc * da * (1 - sa)) / oa);
      }
      dst.data[d + 3] = Math.round(oa * 255);
    }
  }
}

/** Flatten onto a solid colour: the stores reject an icon with an alpha channel. */
function overSolid(image, [r, g, b]) {
  const out = canvas(image.width, image.height);
  for (let i = 0; i < image.data.length; i += 4) {
    const a = image.data[i + 3] / 255;
    out.data[i] = Math.round(r * (1 - a) + image.data[i] * a);
    out.data[i + 1] = Math.round(g * (1 - a) + image.data[i + 1] * a);
    out.data[i + 2] = Math.round(b * (1 - a) + image.data[i + 2] * a);
    out.data[i + 3] = 255;
  }
  return out;
}

/** Multiply alpha by a centred circle's coverage (4x4 supersampled) — round launcher icons. */
function circleMask(image) {
  const { width, height, data } = image;
  const out = canvas(width, height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let hits = 0;
      for (let sy = 0; sy < 4; sy++) {
        for (let sx = 0; sx < 4; sx++) {
          const px = x + (sx + 0.5) / 4 - width / 2;
          const py = y + (sy + 0.5) / 4 - height / 2;
          if (px * px + py * py <= (Math.min(width, height) / 2) ** 2) hits++;
        }
      }
      const i = (y * width + x) * 4;
      out.data[i] = data[i];
      out.data[i + 1] = data[i + 1];
      out.data[i + 2] = data[i + 2];
      out.data[i + 3] = Math.round((data[i + 3] * hits) / 16);
    }
  }
  return out;
}

/** Scale the artwork (trimmed to its ink) to fit a box, keeping the aspect ratio. */
function fit(mark, boxW, boxH) {
  const trim = crop(mark, alphaBounds(mark));
  const scale = Math.min(boxW / trim.width, boxH / trim.height);
  const w = Math.max(1, Math.round(trim.width * scale));
  const h = Math.max(1, Math.round(trim.height * scale));
  return resize(trim, w, h);
}

/** Canvas of the given size with the mark's ink centred in a boxW x boxH area. */
function centeredMark(mark, width, height, boxW, boxH, fill = [0, 0, 0, 0]) {
  const out = canvas(width, height, fill);
  const art = fit(mark, boxW, boxH);
  drawOver(out, art, Math.round((width - art.width) / 2), Math.round((height - art.height) / 2));
  return out;
}

/** Solid-white silhouette of the mark — Android 13's themed ("monochrome") icon layer. */
function silhouette(mark, size) {
  const out = canvas(size, size);
  const art = fit(mark, size, size);
  drawOver(out, art, Math.round((size - art.width) / 2), Math.round((size - art.height) / 2));
  for (let i = 0; i < out.data.length; i += 4) {
    out.data[i] = 255;
    out.data[i + 1] = 255;
    out.data[i + 2] = 255;
  }
  return out;
}

function write(file, buf) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, buf);
  return file;
}

// ── Platform outputs ────────────────────────────────────────────────────────────────────────

const WHITE = [255, 255, 255];

/** Android density buckets → dp scale. Launcher icon 48dp, adaptive layer 108dp. */
const DENSITIES = [
  ['mdpi', 1],
  ['hdpi', 1.5],
  ['xhdpi', 2],
  ['xxhdpi', 3],
  ['xxxhdpi', 4],
];

/** Adaptive icon: 108dp layer, 72dp visible viewport, 66dp safe zone — keep the ink inside it. */
const ADAPTIVE = { layerDp: 108, inkDp: 60 };

/** The launch backgrounds `cap add android` ships (drawable/splash is the fallback). */
const ANDROID_SPLASH = {
  drawable: [480, 320],
  'drawable-port-mdpi': [320, 480],
  'drawable-port-hdpi': [480, 800],
  'drawable-port-xhdpi': [720, 1280],
  'drawable-port-xxhdpi': [960, 1600],
  'drawable-port-xxxhdpi': [1280, 1920],
  'drawable-land-mdpi': [480, 320],
  'drawable-land-hdpi': [800, 480],
  'drawable-land-xhdpi': [1280, 720],
  'drawable-land-xxhdpi': [1600, 960],
  'drawable-land-xxxhdpi': [1920, 1280],
};

/** Launch image: mark ink as a fraction of the shorter side. */
const SPLASH_INK = { android: 0.38, ios: 0.24 };
const IOS_SPLASH = 2732;

const ADAPTIVE_XML = `<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@color/ic_launcher_background"/>
    <foreground android:drawable="@mipmap/ic_launcher_foreground"/>
</adaptive-icon>
`;
const LAUNCHER_BG_XML = `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <color name="ic_launcher_background">#FFFFFF</color>
</resources>
`;
const APPICON_JSON = `${JSON.stringify(
  {
    images: [{ filename: 'AppIcon-512@2x.png', idiom: 'universal', platform: 'ios', size: '1024x1024' }],
    info: { author: 'xcode', version: 1 },
  },
  null,
  2,
)}\n`;
const SPLASH_JSON = `${JSON.stringify(
  {
    images: [
      { idiom: 'universal', filename: 'splash-2732x2732-2.png', scale: '1x' },
      { idiom: 'universal', filename: 'splash-2732x2732-1.png', scale: '2x' },
      { idiom: 'universal', filename: 'splash-2732x2732.png', scale: '3x' },
    ],
    info: { version: 1, author: 'xcode' },
  },
  null,
  2,
)}\n`;

function android(icon, mark) {
  const written = [];
  for (const [bucket, scale] of DENSITIES) {
    const dir = join(ANDROID_RES, `mipmap-${bucket}`);
    const legacy = Math.round(48 * scale);
    const layer = Math.round(ADAPTIVE.layerDp * scale);
    const ink = Math.round(ADAPTIVE.inkDp * scale);
    const square = resize(icon, legacy, legacy);
    written.push(write(join(dir, 'ic_launcher.png'), encodePng(overSolid(square, WHITE), { alpha: false })));
    // Round: a white plate with the mark, clipped to a circle — cropping the bordered square
    // would slice the mark's ring.
    const roundBox = Math.round(legacy * 0.74);
    const round = circleMask(centeredMark(mark, legacy, legacy, roundBox, roundBox, [...WHITE, 255]));
    written.push(write(join(dir, 'ic_launcher_round.png'), encodePng(round)));
    // Android draws a notification's icon as a flat white shape; a full icon would be a white square.
    written.push(write(join(ANDROID_RES, `drawable-${bucket}`, 'ic_stat_news.png'), encodePng(silhouette(mark, Math.round(24 * scale)))));
    written.push(write(join(dir, 'ic_launcher_foreground.png'), encodePng(centeredMark(mark, layer, layer, ink, ink))));
  }
  for (const name of ['ic_launcher.xml', 'ic_launcher_round.xml']) {
    written.push(write(join(ANDROID_RES, 'mipmap-anydpi-v26', name), Buffer.from(ADAPTIVE_XML)));
  }
  written.push(write(join(ANDROID_RES, 'values', 'ic_launcher_background.xml'), Buffer.from(LAUNCHER_BG_XML)));
  for (const [dir, [w, h]] of Object.entries(ANDROID_SPLASH)) {
    const ink = Math.round(Math.min(w, h) * SPLASH_INK.android);
    const image = centeredMark(mark, w, h, ink, ink, [...WHITE, 255]);
    written.push(write(join(ANDROID_RES, dir, 'splash.png'), encodePng(image, { alpha: false })));
  }
  return written;
}

function ios(icon, mark) {
  const written = [];
  const iconDir = join(IOS_APP, 'Assets.xcassets', 'AppIcon.appiconset');
  const splashDir = join(IOS_APP, 'Assets.xcassets', 'Splash.imageset');
  const appIcon = encodePng(overSolid(resize(icon, 1024, 1024), WHITE), { alpha: false });
  written.push(write(join(iconDir, 'AppIcon-512@2x.png'), appIcon));
  written.push(write(join(iconDir, 'Contents.json'), Buffer.from(APPICON_JSON)));
  const ink = Math.round(IOS_SPLASH * SPLASH_INK.ios);
  const splash = encodePng(centeredMark(mark, IOS_SPLASH, IOS_SPLASH, ink, ink, [...WHITE, 255]), { alpha: false });
  for (const name of ['splash-2732x2732.png', 'splash-2732x2732-1.png', 'splash-2732x2732-2.png']) {
    written.push(write(join(splashDir, name), splash));
  }
  written.push(write(join(splashDir, 'Contents.json'), Buffer.from(SPLASH_JSON)));
  return written;
}

// ── Tracked derivatives (`--assets`) ────────────────────────────────────────────────────────

/** Play's feature graphic: 1024x500, no alpha, the icon centred on white. */
function featureGraphic(icon) {
  const width = 1024;
  const height = 500;
  const out = canvas(width, height, [...WHITE, 255]);
  const art = resize(icon, 456, 456);
  drawOver(out, art, Math.round((width - art.width) / 2), Math.round((height - art.height) / 2));
  return encodePng(out, { alpha: false });
}

function assets(icon, mark) {
  const written = [];
  const icon512 = readFileSync(join(ASSETS, 'icon-512.png'));
  const decoded512 = decodePng(icon512);
  if (decoded512.width !== 512 || decoded512.height !== 512) {
    throw new Error(`icon-512.png must be 512x512 (got ${decoded512.width}x${decoded512.height})`);
  }
  if (icon512.length > 1024 * 1024) throw new Error('icon-512.png is over Play\'s 1 MB icon limit');
  for (let i = 3; i < decoded512.data.length; i += 4) {
    if (decoded512.data[i] !== 255) throw new Error('icon-512.png has transparency — Play rejects an alpha icon');
  }

  // Expo's asset conventions (`expo prebuild` is not used today, but the names should not lie).
  written.push(write(join(ASSETS, 'favicon.png'), encodePng(resize(icon, 48, 48), { alpha: false })));
  written.push(write(join(ASSETS, 'android-icon-foreground.png'), encodePng(centeredMark(mark, 1024, 1024, 620, 620))));
  written.push(
    write(
      join(ASSETS, 'android-icon-background.png'),
      encodePng(canvas(1024, 1024, [...WHITE, 255]), { alpha: false }),
    ),
  );
  written.push(write(join(ASSETS, 'android-icon-monochrome.png'), encodePng(silhouette(mark, 1024))));
  written.push(write(join(ASSETS, 'splash-icon.png'), encodePng(centeredMark(mark, 1024, 1024, 560, 560))));

  // Store listing graphics (Play asks for 512x512 + a 1024x500 feature graphic up front).
  written.push(write(join(STORE, 'play-icon-512.png'), icon512));
  written.push(write(join(STORE, 'play-feature-graphic-1024x500.png'), featureGraphic(icon)));

  // Landing site (`landing/` is a Cloudflare Pages static page).
  written.push(write(join(LANDING, 'favicon.png'), encodePng(resize(icon, 48, 48), { alpha: false })));
  written.push(write(join(LANDING, 'icon.png'), icon512));
  return written;
}

// ── Main ────────────────────────────────────────────────────────────────────────────────────

function readAsset(name) {
  const file = join(ASSETS, name);
  if (!existsSync(file)) throw new Error(`missing brand source ${relative(REPO, file)}`);
  return decodePng(readFileSync(file));
}

const icon = readAsset('icon.png');
if (icon.width !== 1024 || icon.height !== 1024) {
  throw new Error(`icon.png must be 1024x1024 (got ${icon.width}x${icon.height})`);
}
for (let i = 3; i < icon.data.length; i += 4) {
  if (icon.data[i] !== 255) throw new Error('icon.png has an alpha channel — the stores reject that; export it flat');
}

const mark = readAsset('icon-mark.png');
if (mark.width !== 1024 || mark.height !== 1024) {
  throw new Error(`icon-mark.png must be 1024x1024 (got ${mark.width}x${mark.height})`);
}
if (mark.data[3] !== 0) throw new Error('icon-mark.png must have a transparent background');

const ink = alphaBounds(mark);
const wrote = [];
if (existsSync(ANDROID_RES)) wrote.push(...android(icon, mark));
else console.log('[patch-icons] no android/ yet — skipped (run after `cap add android`)');
if (existsSync(IOS_APP)) wrote.push(...ios(icon, mark));
else console.log('[patch-icons] no ios/ yet — skipped (run after `cap add ios`)');
if (WRITE_ASSETS) wrote.push(...assets(icon, mark));

console.log(
  `[patch-icons] wrote ${wrote.length} files — mark ink ${ink.width}x${ink.height} in a 1024 canvas` +
    (WRITE_ASSETS ? '; refreshed mobile/assets, store/ and landing/ derivatives' : ''),
);
