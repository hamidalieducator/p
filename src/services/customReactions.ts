/** Reactions are small, static raster thumbnails. They stay in the existing
 * signed and encrypted message-control channel, never on an external host. */
export const CUSTOM_REACTION_PREFIX = 'data:image/png;base64,';
export const MAX_REACTION_EDGE = 192;
export const MAX_REACTION_DATA_LENGTH = 48_000;
const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

/** Validate before allowing a reaction on either side of the wire. Do not
 * accept remote URLs, active formats, unbounded dimensions or animated PNGs. */
export function isCustomReaction(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > MAX_REACTION_DATA_LENGTH ||
      !value.startsWith(CUSTOM_REACTION_PREFIX)) return false;
  const encoded = value.slice(CUSTOM_REACTION_PREFIX.length);
  if (encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) return false;
  try {
    const raw = atob(encoded);
    if (btoa(raw) !== encoded || raw.length < 45 || raw.slice(0, 8) !== '\x89PNG\r\n\x1a\n') return false;
    const bytes = Uint8Array.from(raw, c => c.charCodeAt(0));
    const view = new DataView(bytes.buffer);
    if (view.getUint32(8) !== 13 || raw.slice(12, 16) !== 'IHDR') return false;
    const width = view.getUint32(16), height = view.getUint32(20);
    if (!width || !height || width > MAX_REACTION_EDGE || height > MAX_REACTION_EDGE) return false;
    // Reject invalid chunk framing, animation and trailing bytes. The image
    // decoder still checks pixel data and checksums when rendering.
    let offset = 8, hasPixels = false;
    while (offset + 12 <= bytes.length) {
      const size = view.getUint32(offset);
      const type = raw.slice(offset + 4, offset + 8);
      if (size > bytes.length - offset - 12 || !/^[A-Za-z]{4}$/.test(type)) return false;
      if (['acTL', 'fcTL', 'fdAT'].includes(type) || (offset !== 8 && type === 'IHDR')) return false;
      offset += size + 12;
      if (type === 'IDAT' && size > 0) hasPixels = true;
      if (type === 'IEND') return size === 0 && hasPixels && offset === bytes.length;
    }
    return false;
  } catch { return false; }
}

export function encodeReactionImage(source: CanvasImageSource, width: number, height: number): string {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw Error('This image could not be opened.');
  }
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  if (!context) throw Error('Image editing is unavailable on this device.');
  for (const edge of [MAX_REACTION_EDGE, 160, 128, 112, 96, 80, 64]) {
    const scale = Math.min(1, edge / Math.max(width, height));
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    context.drawImage(source, 0, 0, canvas.width, canvas.height);
    const data = canvas.toDataURL('image/png');
    if (isCustomReaction(data)) return data;
  }
  throw Error('This image could not be made small enough for a reaction.');
}

export async function prepareReactionImage(file: File): Promise<string> {
  if (!file.size || file.size > MAX_UPLOAD_BYTES ||
      !/^image\/(?:jpeg|png|webp|gif|bmp|avif|heic|heif|x-icon|vnd\.microsoft\.icon|tiff)$/i.test(file.type)) {
    throw Error('Choose a supported picture under 20 MB.');
  }
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    if (image.naturalWidth * image.naturalHeight > 40_000_000) throw Error('This picture is too large to process.');
    return encodeReactionImage(image, image.naturalWidth, image.naturalHeight);
  } catch (error) {
    if (error instanceof DOMException) throw Error('This picture could not be opened on this device.');
    throw error;
  } finally {
    URL.revokeObjectURL(url);
  }
}
