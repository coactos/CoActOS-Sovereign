/** Choosing a picture. It is made small here, so the original (with where it was taken) never leaves the device. */
const SIDE = 512;
const LOGO_SIDE = 1024;

/** For your icon: square, as base64 JPEG; null when nothing was chosen. */
export const pickPicture = () => pick((img, c) => {
  const from = Math.min(img.naturalWidth, img.naturalHeight);
  c.canvas.width = c.canvas.height = SIDE;
  // A see-through picture gets a white ground: JPEG has no transparency.
  c.fillStyle = '#fff';
  c.fillRect(0, 0, SIDE, SIDE);
  c.drawImage(img, (img.naturalWidth - from) / 2, (img.naturalHeight - from) / 2, from, from, 0, 0, SIDE, SIDE);
  return c.canvas.toDataURL('image/jpeg', 0.88);
});

/** For an organization: all of it, see-through where it is, as base64 PNG; null when nothing was chosen. */
export const pickLogo = () => pick((img, c) => {
  // An SVG without a size of its own has none to go by.
  const [w, h] = [img.naturalWidth || LOGO_SIDE, img.naturalHeight || LOGO_SIDE];
  const scale = Math.min(1, LOGO_SIDE / Math.max(w, h));
  c.canvas.width = Math.round(w * scale); c.canvas.height = Math.round(h * scale);
  c.drawImage(img, 0, 0, c.canvas.width, c.canvas.height);
  return c.canvas.toDataURL('image/png');
});

async function pick(draw: (img: HTMLImageElement, c: CanvasRenderingContext2D) => string): Promise<string | null> {
  if (typeof document === 'undefined') throw new Error('Pictures cannot be chosen on this device.');
  const file = await new Promise<File | null>((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.onchange = () => resolve(input.files?.[0] ?? null);
    input.addEventListener('cancel', () => resolve(null));
    input.click();
  });
  if (!file) return null;
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error('That file could not be opened as a picture.'));
      i.src = url;
    });
    return draw(img, document.createElement('canvas').getContext('2d')!).split(',')[1];
  } finally { URL.revokeObjectURL(url); }
}
