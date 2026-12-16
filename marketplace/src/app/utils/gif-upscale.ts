/**
 * Enlarges an animated (or still) GIF with hard pixel edges, keeping it a GIF: every frame's
 * colour indexes are scaled, and everything else is kept as it was (palettes, transparency, frame
 * timings, looping, how frames replace each other). Each result pixel takes the source pixel under
 * its centre, the lower one when the centre is exactly on a boundary: what Chrome's canvas does
 * with smoothing off (measured for sources 12 to 1024 px wide), so it matches the item page's PNG
 * download. Throws on a file that isn't a GIF it can read.
 *
 * Given a box, the result is that size with the picture at left/top in it, the rest clear
 * (transparent pixels).
 */
export function upscaleGif(
  input: Uint8Array,
  width: number,
  height: number,
  box: { width: number; height: number; left: number; top: number } = { width, height, left: 0, top: 0 },
): Uint8Array {
  const reader = new Reader(input);
  const signature = String.fromCharCode(...reader.bytes(6));
  if (signature !== 'GIF89a' && signature !== 'GIF87a') throw new Error('Not a GIF');

  const sourceWidth = reader.u16();
  const sourceHeight = reader.u16();
  const screenFlags = reader.u8();
  const background = reader.u8();
  const aspect = reader.u8();
  if (!sourceWidth || !sourceHeight) throw new Error('GIF without a size');
  const globalTable = screenFlags & 0x80 ? reader.bytes(3 * (2 << (screenFlags & 7))) : null;

  // The source column (row) result pixel X takes, and the first result pixel that takes source
  // column (row) x: floor(((2X + 1) × source − 1) / (2 × result)), in whole numbers
  const pick = (X: number, source: number, result: number) => Math.floor(((2 * X + 1) * source - 1) / (2 * result));
  const start = (x: number, source: number, result: number) => Math.max(0, Math.ceil((2 * result * x + 1 - source) / (2 * source)));
  const startX = (x: number) => start(x, sourceWidth, width);
  const startY = (y: number) => start(y, sourceHeight, height);

  const out = new Writer();
  out.bytes([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]); // GIF89a
  out.u16(box.width);
  out.u16(box.height);
  out.u8(screenFlags);
  out.u8(background);
  out.u8(aspect);
  if (globalTable) out.bytes(globalTable);

  // Extensions since the last frame (frame timing and transparency, looping, comments), kept as
  // they are, but held back so the first frame's transparency can be set
  let pending: { label: number; data: Uint8Array }[] = [];
  const flush = () => {
    for (const { label, data } of pending) {
      out.u8(0x21);
      out.u8(label);
      out.bytes(data);
    }
    pending = [];
  };
  let first = true;

  for (;;) {
    const block = reader.u8();
    if (block === 0x3B) break; // trailer

    if (block === 0x21) {
      const label = reader.u8();
      pending.push({ label, data: reader.subBlocksRaw() });
      continue;
    }

    if (block !== 0x2C) throw new Error(`Unexpected GIF block ${block}`);

    const left = reader.u16();
    const top = reader.u16();
    const frameWidth = reader.u16();
    const frameHeight = reader.u16();
    const frameFlags = reader.u8();
    const localTable = frameFlags & 0x80 ? reader.bytes(3 * (2 << (frameFlags & 7))) : null;
    const minCodeSize = reader.u8();
    let pixels = lzwDecode(reader.subBlocks(), minCodeSize, frameWidth * frameHeight);
    if (frameFlags & 0x40) pixels = deinterlace(pixels, frameWidth, frameHeight);

    // The frame's place in the result, and each of its pixels from the source pixel under it
    const newLeft = startX(left);
    const newTop = startY(top);
    const newWidth = Math.max(0, startX(left + frameWidth) - newLeft);
    const newHeight = Math.max(0, startY(top + frameHeight) - newTop);
    const scaled = new Uint8Array(newWidth * newHeight);
    for (let y = 0; y < newHeight; y++) {
      const sourceY = Math.min(frameHeight - 1, Math.max(0, pick(newTop + y, sourceHeight, height) - top));
      for (let x = 0; x < newWidth; x++) {
        const sourceX = Math.min(frameWidth - 1, Math.max(0, pick(newLeft + x, sourceWidth, width) - left));
        scaled[y * newWidth + x] = pixels[sourceY * frameWidth + sourceX];
      }
    }

    let frame = { left: box.left + newLeft, top: box.top + newTop, width: newWidth, height: newHeight, pixels: scaled };
    let flags = frameFlags & ~0x40; // written row by row, not interlaced
    let table = localTable;
    let codeSize = minCodeSize;

    // The first frame covers the whole box, clear where the picture isn't: programs other than
    // browsers fill what no frame covers with the background colour
    const covers = !frame.left && !frame.top && frame.width === box.width && frame.height === box.height;
    if (first && !covers) {
      const clear = clearPixels(pending, frame.pixels, localTable ?? globalTable);
      if (clear) {
        if (clear.table) {
          table = clear.table;
          flags = (flags & ~0x07) | 0x80 | (Math.log2(clear.table.length / 3) - 1);
        }
        codeSize = Math.max(codeSize, Math.max(2, Math.ceil(Math.log2(clear.index + 1))));
        const padded = new Uint8Array(box.width * box.height).fill(clear.index);
        for (let y = 0; y < frame.height; y++) {
          padded.set(frame.pixels.subarray(y * frame.width, (y + 1) * frame.width), (frame.top + y) * box.width + frame.left);
        }
        frame = { left: 0, top: 0, width: box.width, height: box.height, pixels: padded };
      }
    }
    first = false;

    flush();
    out.u8(0x2C);
    out.u16(frame.left);
    out.u16(frame.top);
    out.u16(frame.width);
    out.u16(frame.height);
    out.u8(flags);
    if (table) out.bytes(table);
    out.u8(codeSize);
    out.subBlocks(lzwEncode(frame.pixels, codeSize));
  }

  flush();
  out.u8(0x3B);
  return out.result();
}

/**
 * A colour index for clear pixels in the first frame, setting its transparency (in its frame
 * timing extension, added if it has none): its own transparent colour; else a colour added to a
 * copy of its colour table (returned, to go with the frame); else a colour it doesn't use. Null
 * when there's none to be had.
 */
function clearPixels(
  extensions: { label: number; data: Uint8Array }[],
  pixels: Uint8Array,
  colours: Uint8Array | null,
): { index: number; table?: Uint8Array } | null {
  // A frame timing extension's data: 4, flags, delay (2 bytes), transparent colour, 0
  const timing = extensions.find(({ label, data }) => label === 0xF9 && data.length === 6 && data[0] === 4);
  if (timing && timing.data[1] & 1) return { index: timing.data[4] };
  if (!colours) return null;

  let result: { index: number; table?: Uint8Array } | null = null;
  const size = colours.length / 3;
  if (size < 256) {
    const table = new Uint8Array(colours.length * 2);
    table.set(colours);
    result = { index: size, table };
  } else {
    const used = new Uint8Array(256);
    for (const pixel of pixels) used[pixel] = 1;
    const index = used.indexOf(0);
    if (index >= 0) result = { index };
  }
  if (!result) return null;

  const data = timing ? Uint8Array.from(timing.data) : Uint8Array.from([4, 0, 0, 0, 0, 0]);
  data[1] |= 1;
  data[4] = result.index;
  if (timing) timing.data = data;
  else extensions.push({ label: 0xF9, data });
  return result;
}

/** Reads a GIF's bytes in order */
class Reader {
  private position = 0;

  constructor(private data: Uint8Array) {}

  u8(): number {
    if (this.position >= this.data.length) throw new Error('GIF ends early');
    return this.data[this.position++];
  }

  u16(): number {
    return this.u8() | (this.u8() << 8);
  }

  bytes(length: number): Uint8Array {
    if (this.position + length > this.data.length) throw new Error('GIF ends early');
    const bytes = this.data.subarray(this.position, this.position + length);
    this.position += length;
    return bytes;
  }

  /** Data sub-blocks, joined */
  subBlocks(): Uint8Array {
    const parts: Uint8Array[] = [];
    let total = 0;
    for (let size = this.u8(); size; size = this.u8()) {
      parts.push(this.bytes(size));
      total += size;
    }
    const joined = new Uint8Array(total);
    let offset = 0;
    for (const part of parts) {
      joined.set(part, offset);
      offset += part.length;
    }
    return joined;
  }

  /** Data sub-blocks as they are, sizes and terminator included */
  subBlocksRaw(): Uint8Array {
    const start = this.position;
    for (let size = this.u8(); size; size = this.u8()) this.bytes(size);
    return this.data.subarray(start, this.position);
  }
}

/** Builds a GIF's bytes */
class Writer {
  private chunks: number[] = [];

  u8(value: number): void {
    this.chunks.push(value & 0xFF);
  }

  u16(value: number): void {
    this.u8(value);
    this.u8(value >> 8);
  }

  bytes(values: ArrayLike<number>): void {
    for (let i = 0; i < values.length; i++) this.chunks.push(values[i]);
  }

  /** Data in sub-blocks of up to 255 bytes, then the terminator */
  subBlocks(data: Uint8Array): void {
    for (let offset = 0; offset < data.length; offset += 255) {
      const block = data.subarray(offset, offset + 255);
      this.u8(block.length);
      this.bytes(block);
    }
    this.u8(0);
  }

  result(): Uint8Array {
    return Uint8Array.from(this.chunks);
  }
}

/** GIF's LZW: a frame's colour indexes from its compressed data */
function lzwDecode(data: Uint8Array, minCodeSize: number, pixelCount: number): Uint8Array {
  const clear = 1 << minCodeSize;
  const end = clear + 1;
  const pixels = new Uint8Array(pixelCount);
  // Each code's string: its last byte and the code before it
  const prefix = new Int16Array(4096);
  const suffix = new Uint8Array(4096);
  const first = new Uint8Array(4096);
  for (let i = 0; i < clear; i++) {
    prefix[i] = -1;
    suffix[i] = i;
    first[i] = i;
  }
  const stack = new Uint8Array(4097);

  let codeSize = minCodeSize + 1;
  let next = end + 1;
  let previous = -1;
  let bits = 0;
  let bitCount = 0;
  let out = 0;

  for (let i = 0; i < data.length && out < pixelCount; ) {
    while (bitCount < codeSize && i < data.length) {
      bits |= data[i++] << bitCount;
      bitCount += 8;
    }
    if (bitCount < codeSize) break;
    const code = bits & ((1 << codeSize) - 1);
    bits >>>= codeSize;
    bitCount -= codeSize;

    if (code === clear) {
      codeSize = minCodeSize + 1;
      next = end + 1;
      previous = -1;
      continue;
    }
    if (code === end) break;

    let current = code;
    let top = 0;
    if (code >= next) {
      // The code being defined right now: the previous string and its first byte
      if (previous < 0) break;
      stack[top++] = first[previous];
      current = previous;
    }
    while (current >= clear) {
      stack[top++] = suffix[current];
      current = prefix[current];
    }
    stack[top++] = current;
    while (top && out < pixelCount) pixels[out++] = stack[--top];

    if (previous >= 0 && next < 4096) {
      prefix[next] = previous;
      suffix[next] = code >= next ? first[previous] : first[code];
      first[next] = first[previous];
      next++;
      if (next === 1 << codeSize && codeSize < 12) codeSize++;
    }
    previous = code;
  }
  return pixels;
}

/** GIF's LZW: compresses a frame's colour indexes */
function lzwEncode(pixels: Uint8Array, minCodeSize: number): Uint8Array {
  const clear = 1 << minCodeSize;
  const end = clear + 1;
  const output: number[] = [];
  let bits = 0;
  let bitCount = 0;
  let codeSize = minCodeSize + 1;
  const emit = (code: number) => {
    bits |= code << bitCount;
    bitCount += codeSize;
    while (bitCount >= 8) {
      output.push(bits & 0xFF);
      bits >>>= 8;
      bitCount -= 8;
    }
  };

  // Strings seen so far: (code of the string before, next byte) to its code
  let table = new Map<number, number>();
  let next = end + 1;
  emit(clear);

  if (pixels.length) {
    let current = pixels[0];
    for (let i = 1; i < pixels.length; i++) {
      const pixel = pixels[i];
      const key = (current << 8) | pixel;
      const known = table.get(key);
      if (known !== undefined) {
        current = known;
        continue;
      }
      emit(current);
      if (next < 4096) {
        table.set(key, next++);
        // The decoder widens its codes one code later than this, so widen after passing the limit
        if (next > 1 << codeSize && codeSize < 12) codeSize++;
      } else {
        emit(clear);
        table = new Map();
        next = end + 1;
        codeSize = minCodeSize + 1;
      }
      current = pixel;
    }
    emit(current);
  }
  emit(end);
  if (bitCount > 0) output.push(bits & 0xFF);
  return Uint8Array.from(output);
}

/** An interlaced frame's rows back in order (GIF interlacing: every 8th row, then 4th, 2nd, odd) */
function deinterlace(pixels: Uint8Array, width: number, height: number): Uint8Array {
  const rows = new Uint8Array(pixels.length);
  let source = 0;
  for (const [start, step] of [[0, 8], [4, 8], [2, 4], [1, 2]]) {
    for (let y = start; y < height; y += step) {
      rows.set(pixels.subarray(source * width, (source + 1) * width), y * width);
      source++;
    }
  }
  return rows;
}
