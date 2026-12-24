/** Choosing a picture for your icon. It is made small and square here, so the original (with where it was taken) never leaves the device. */
const SIDE = 512;

/** The chosen picture as base64 JPEG; null when nothing was chosen. */
export async function pickPicture(): Promise<string | null> {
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
    const from = Math.min(img.naturalWidth, img.naturalHeight);
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = SIDE;
    const c = canvas.getContext('2d')!;
    // A see-through picture gets a white ground: JPEG has no transparency.
    c.fillStyle = '#fff';
    c.fillRect(0, 0, SIDE, SIDE);
    c.drawImage(img, (img.naturalWidth - from) / 2, (img.naturalHeight - from) / 2, from, from, 0, 0, SIDE, SIDE);
    return canvas.toDataURL('image/jpeg', 0.88).split(',')[1];
  } finally { URL.revokeObjectURL(url); }
}
