/**
 * Server-side image resizing for the landing-page logo.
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