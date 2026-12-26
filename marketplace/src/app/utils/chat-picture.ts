/**
 * Pictures sent in chat. They go inside the message itself (Mingo Mart stores nothing), and an XMTP
 * message can be 1 MB at most.
 */

/** The biggest picture that fits, with room for the rest of the message */
export const MAX_PICTURE_BYTES = 900_000;

/** The kinds of picture that can be sent */
export const PICTURE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif'];

const LONGEST_SIDES = [1600, 1200, 900, 640];
const QUALITIES = [0.85, 0.7];

/** Why a picture can't be sent, in words for the user */
export class PictureError extends Error {}

export interface PreparedPicture {
  filename: string;
  mimeType: string;
  content: Uint8Array<ArrayBuffer>;
}

export function isPicture(mimeType: string | undefined): boolean {
  return !!mimeType && PICTURE_TYPES.includes(mimeType);
}

/** A picture's type from its first bytes, or failing that its name; none if it isn't one */
export function pictureType(filename?: string, bytes?: Uint8Array): string | undefined {
  if (bytes) {
    const text = (start: number, end: number) => String.fromCharCode(...bytes.subarray(start, end));
    if (text(1, 4) === 'PNG') return 'image/png';
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
    if (text(0, 4) === 'GIF8') return 'image/gif';
    if (text(0, 4) === 'RIFF' && text(8, 12) === 'WEBP') return 'image/webp';
    if (text(4, 12) === 'ftypavif' || text(4, 12) === 'ftypavis') return 'image/avif';
    return undefined;
  }
  const extension = /\.(png|jpe?g|gif|webp|avif)$/i.exec(filename ?? '')?.[1].toLowerCase();
  return extension && `image/${extension === 'jpg' ? 'jpeg' : extension}`;
}

/**
 * A picture ready to send. PNGs and GIFs that fit go as they are, so pixel art stays exact. Photos
 * (JPEG and the like) are always drawn again, which leaves out where they were taken; so is
 * whatever doesn't fit, smaller until it does.
 * @throws PictureError if it can't be sent
 */
export async function preparePicture(file: File): Promise<PreparedPicture> {
  const content = new Uint8Array(await file.arrayBuffer());
  const mimeType = pictureType(undefined, content);
  if (!mimeType) throw new PictureError('Only PNG, JPEG, GIF, WebP and AVIF pictures can be sent.');

  const animated = isAnimated(content, mimeType);
  const asIs = mimeType === 'image/png' || mimeType === 'image/gif' || animated;
  if (asIs && content.length <= MAX_PICTURE_BYTES) return { filename: file.name || 'picture', mimeType, content };
  if (animated) throw new PictureError(`That animation is too big to send. They can be up to ${MAX_PICTURE_BYTES / 1000} KB.`);

  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(new Blob([content], { type: mimeType }), { imageOrientation: 'from-image' });
  } catch {
    throw new PictureError('Couldn\'t read that picture.');
  }
  try {
    const longest = Math.max(bitmap.width, bitmap.height);
    for (const side of LONGEST_SIDES) {
      for (const quality of QUALITIES) {
        const blob = await redraw(bitmap, Math.min(1, side / longest), quality);
        if (blob.size > MAX_PICTURE_BYTES) continue;
        const name = (file.name || 'picture').replace(/\.[^.]*$/, '');
        return {
          filename: `${name}.${blob.type === 'image/webp' ? 'webp' : 'jpg'}`,
          mimeType: blob.type,
          content: new Uint8Array(await blob.arrayBuffer()),
        };
      }
    }
  } finally {
    bitmap.close();
  }
  throw new PictureError('That picture is too big to send.');
}

/** WebP, or JPEG where the browser can't make one (Safari) */
async function redraw(bitmap: ImageBitmap, scale: number, quality: number): Promise<Blob> {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const context = canvas.getContext('2d')!;
  context.imageSmoothingQuality = 'high';

  const draw = () => context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const save = (type: string) => new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));

  draw();
  const webp = await save('image/webp');
  if (webp?.type === 'image/webp') return webp;

  // JPEG has no see-through: on white rather than black
  context.globalCompositeOperation = 'destination-over';
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  const jpeg = await save('image/jpeg');
  if (!jpeg) throw new PictureError('Couldn\'t read that picture.');
  return jpeg;
}

function isAnimated(bytes: Uint8Array, mimeType: string): boolean {
  if (mimeType === 'image/gif') return gifFrames(bytes) > 1;
  // An animated PNG says so before its picture data, an animated WebP or AVIF near its start
  const text = (start: number) => String.fromCharCode(...bytes.subarray(start, start + 4));
  if (mimeType === 'image/webp') return text(12) === 'VP8X' && !!(bytes[20] & 2);
  if (mimeType === 'image/avif') return text(8) === 'avis';
  if (mimeType !== 'image/png') return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let at = 8; at + 8 <= bytes.length; at += 12 + view.getUint32(at)) {
    const chunk = text(at + 4);
    if (chunk === 'acTL') return true;
    if (chunk === 'IDAT') return false;
  }
  return false;
}

/** How many frames a GIF has (stops at two) */
function gifFrames(bytes: Uint8Array): number {
  const tableSize = (flags: number) => flags & 0x80 ? 3 * 2 ** ((flags & 7) + 1) : 0;
  const skipBlocks = (at: number) => {
    while (bytes[at]) at += bytes[at] + 1;
    return at + 1;
  };

  let frames = 0;
  let at = 13 + tableSize(bytes[10]);
  while (at < bytes.length && frames < 2) {
    if (bytes[at] === 0x21) {
      at = skipBlocks(at + 2);
    } else if (bytes[at] === 0x2c) {
      frames++;
      at = skipBlocks(at + 10 + tableSize(bytes[at + 9]) + 1);
    } else {
      break;
    }
  }
  return frames;
}
