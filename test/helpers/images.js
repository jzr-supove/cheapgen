// Minimal image files built in memory, so no binary fixtures are needed. They are structurally
// valid up to the fields a header reader needs (type signature, width, height), not decodable
// pictures. Every builder returns a Buffer.
import fs from 'node:fs';
import path from 'node:path';

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

const crc32 = (buf) => {
  let c = 0xFFFFFFFF;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
};

// ---- PNG: signature, IHDR (width, height), IEND ----------------------------------------------

const pngChunk = (type, data) => {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const typed = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typed));
  return Buffer.concat([length, typed, crc]);
};

export function pngBytes(width, height) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type: RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]),
    pngChunk('IHDR', ihdr),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// ---- JPEG: SOI, APP0, optional large APP1 segments, DQT, SOF0 or SOF2, SOS, EOI ---------------

const jpegSegment = (marker, payload) => {
  const head = Buffer.alloc(4);
  head[0] = 0xFF;
  head[1] = marker;
  head.writeUInt16BE(payload.length + 2, 2);
  return Buffer.concat([head, payload]);
};

/**
 * @param {{ progressive?: boolean, app1Bytes?: number }} opts  app1Bytes: total size of APP1
 *   (EXIF-like) data placed before the frame header, so the size is far from the start of the file.
 */
export function jpegBytes(width, height, { progressive = false, app1Bytes = 0 } = {}) {
  const parts = [
    Buffer.from([0xFF, 0xD8]),
    jpegSegment(0xE0, Buffer.from([0x4A, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00])),
  ];
  for (let left = app1Bytes; left > 0; left -= 60000) {
    const size = Math.max(6, Math.min(left, 60000));
    parts.push(jpegSegment(0xE1, Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), Buffer.alloc(size - 6, 0x20)])));
  }
  parts.push(jpegSegment(0xDB, Buffer.concat([Buffer.from([0x00]), Buffer.alloc(64, 0x10)])));
  const frame = Buffer.alloc(15);
  frame[0] = 8; // sample precision
  frame.writeUInt16BE(height, 1);
  frame.writeUInt16BE(width, 3);
  frame[5] = 3; // components
  frame.set([1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1], 6);
  parts.push(jpegSegment(progressive ? 0xC2 : 0xC0, frame));
  parts.push(jpegSegment(0xDA, Buffer.from([3, 1, 0, 2, 0x11, 3, 0x11, 0, 63, 0])));
  parts.push(Buffer.from([0xFF, 0xD9]));
  return Buffer.concat(parts);
}

// ---- WebP: RIFF container with a lossy (VP8), lossless (VP8L) or extended (VP8X) image --------

const webpChunk = (fourcc, data) => {
  const head = Buffer.alloc(8);
  head.write(fourcc, 0, 'ascii');
  head.writeUInt32LE(data.length, 4);
  return Buffer.concat([head, data, Buffer.alloc(data.length % 2)]);
};

const riff = (...chunks) => {
  const body = Buffer.concat([Buffer.from('WEBP', 'ascii'), ...chunks]);
  const head = Buffer.alloc(8);
  head.write('RIFF', 0, 'ascii');
  head.writeUInt32LE(body.length, 4);
  return Buffer.concat([head, body]);
};

const lossyData = (width, height) => {
  const data = Buffer.alloc(20);
  data.set([0x50, 0x01, 0x00], 0); // frame tag: key frame, shown, first partition of 10 bytes
  data.set([0x9D, 0x01, 0x2A], 3); // start code
  data.writeUInt16LE(width & 0x3FFF, 6);
  data.writeUInt16LE(height & 0x3FFF, 8);
  return data;
};

const losslessData = (width, height) => {
  const data = Buffer.alloc(12);
  data[0] = 0x2F; // signature
  data.writeUInt32LE(((width - 1) & 0x3FFF) | (((height - 1) & 0x3FFF) << 14), 1);
  return data;
};

export const webpLossyBytes = (width, height) => riff(webpChunk('VP8 ', lossyData(width, height)));
export const webpLosslessBytes = (width, height) => riff(webpChunk('VP8L', losslessData(width, height)));

export function webpExtendedBytes(width, height) {
  const data = Buffer.alloc(10);
  data[0] = 0x10; // flags: alpha
  data.writeUIntLE(width - 1, 4, 3);
  data.writeUIntLE(height - 1, 7, 3);
  return riff(webpChunk('VP8X', data), webpChunk('VP8L', losslessData(width, height)));
}

/** Every supported format, for table-driven tests. */
export const FORMATS = [
  { name: 'PNG', ext: '.png', make: pngBytes },
  { name: 'JPEG baseline', ext: '.jpg', make: (w, h) => jpegBytes(w, h) },
  { name: 'JPEG progressive', ext: '.jpg', make: (w, h) => jpegBytes(w, h, { progressive: true }) },
  { name: 'JPEG with 200 KB of EXIF before the frame header', ext: '.jpeg', make: (w, h) => jpegBytes(w, h, { app1Bytes: 200_000 }) },
  { name: 'WebP lossy', ext: '.webp', make: webpLossyBytes },
  { name: 'WebP lossless', ext: '.webp', make: webpLosslessBytes },
  { name: 'WebP extended', ext: '.webp', make: webpExtendedBytes },
];

/** Writes `bytes` to <dir>/<name> and returns the absolute path. */
export function writeImage(dir, name, bytes) {
  const file = path.join(dir, name);
  fs.writeFileSync(file, bytes);
  return file;
}

/** Grows a file to `size` bytes without writing the data (the header stays valid). */
export function growTo(file, size) {
  fs.truncateSync(file, size);
  return file;
}

export const MB = 1024 * 1024;
