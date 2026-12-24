/**
 * Server-side image resizing for the landing-page logo and members' pictures.
 *
 * Uses `jimp-compact` (already present as a dependency of Expo's image-utils) so the
 * server can downscale an uploaded logo to at most 512×512 without pulling in a native
 * module. Pure JavaScript, so it runs unchanged in the Docker image.
 */
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

const MAX_DIMENSION = 512;
const STORED_MIMES = new Set(['image/jpeg', 'image/png']);

/** Downscale an image buffer to fit inside 512×512 (never upscales) and re-encode it. */
export async function resizeLogoImage(input: Buffer, mime: string): Promise<{ data: Buffer; mime: string }> {
  // Loaded lazily so a missing install fails only on upload, never at server startup.
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const Jimp = require('jimp-compact');
  const outMime = STORED_MIMES.has(mime) ? mime : 'image/png';
  const image = await Jimp.read(input);
  const width = image.getWidth();
  const height = image.getHeight();
  const scale = Math.min(1, MAX_DIMENSION / Math.max(width, height));
  if (scale < 1) {
    image.resize(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
  }
  const data = await image.getBufferAsync(outMime);
  return { data: Buffer.from(data), mime: outMime };
}

const PICTURE_SIZE = 256;
const MAX_PICTURE_SIDE = 4096;

/** The width and height a PNG or JPEG says it has, read without decoding it; null for anything else. */
export function imageSize(b: Buffer): { width: number; height: number; mime: 'image/png' | 'image/jpeg' } | null {
  if (b.length >= 24 && b.readUInt32BE(0) === 0x89504e47 && b.toString('latin1', 12, 16) === 'IHDR') {
    return { width: b.readUInt32BE(16), height: b.readUInt32BE(20), mime: 'image/png' };
  }
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < b.length && b[i] === 0xff) {
    const marker = b[i + 1];
    if (marker === 0xff) { i += 1; continue; }
    // The frame headers (SOF0–SOF15) hold the size; C4, C8 and CC are other tables.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { height: b.readUInt16BE(i + 5), width: b.readUInt16BE(i + 7), mime: 'image/jpeg' };
    }
    i += 2 + b.readUInt16BE(i + 2);
  }
  return null;
}

/**
 * A member's picture as a square of at most 256×256. Any member can send one, so a file
 * that would unpack to something huge is refused before it is decoded. Re-encoding also
 * drops what a camera wrote into the file, such as where the picture was taken.
 */
export async function squarePicture(input: Buffer): Promise<{ data: Buffer; mime: string } | null> {
  const size = imageSize(input);
  if (!size || !size.width || !size.height || size.width > MAX_PICTURE_SIDE || size.height > MAX_PICTURE_SIDE) return null;
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const Jimp = require('jimp-compact');
  const image = await Jimp.read(input);
  const side = Math.min(PICTURE_SIZE, image.getWidth(), image.getHeight());
  image.cover(side, side);
  return { data: Buffer.from(await image.getBufferAsync(size.mime)), mime: size.mime };
}
