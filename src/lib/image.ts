import { t as T } from './lang';

/** Downscale a photo on the device (this also drops its location data). Hashes are taken from the ORIGINAL bytes. */
export async function compress(file: Blob, maxSide = 2000): Promise<Blob> {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
  c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height);
  return new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error(T('Görüntü işlenemedi.', 'Gambar tidak dapat diproses.')))), 'image/jpeg', 0.85));
}
