// Draws the extension icons (an "A" on an indigo rounded square) as PNG files, without any image library.
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
};
const png = (size, rgba) => {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 6, 0, 0, 0], 8); // 8-bit RGBA
  const rows = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    rows[y * (size * 4 + 1)] = 0;
    rgba.copy(rows, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(rows, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
};

const distToSegment = (px, py, ax, ay, bx, by) => {
  const dx = bx - ax, dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
};
const inRoundedSquare = (x, y, r) => {
  const cx = Math.min(Math.max(x, r), 1 - r), cy = Math.min(Math.max(y, r), 1 - r);
  return Math.hypot(x - cx, y - cy) <= r;
};

function draw(size) {
  const out = Buffer.alloc(size * size * 4);
  const N = 4; // 4x4 samples per pixel for smooth edges
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      let bg = 0, fg = 0;
      for (let sy = 0; sy < N; sy++)
        for (let sx = 0; sx < N; sx++) {
          const u = (x + (sx + 0.5) / N) / size, v = (y + (sy + 0.5) / N) / size;
          if (!inRoundedSquare(u, v, 0.22)) continue;
          bg++;
          const stroke = 0.115;
          if (distToSegment(u, v, 0.28, 0.77, 0.5, 0.23) <= stroke / 2 || distToSegment(u, v, 0.5, 0.23, 0.72, 0.77) <= stroke / 2 || distToSegment(u, v, 0.37, 0.6, 0.63, 0.6) <= 0.095 / 2) fg++;
        }
      const total = N * N;
      const a = bg / total, w = bg ? fg / bg : 0;
      const i = (y * size + x) * 4;
      out[i] = Math.round(79 + (255 - 79) * w); // indigo 4f46e5 to white
      out[i + 1] = Math.round(70 + (255 - 70) * w);
      out[i + 2] = Math.round(229 + (255 - 229) * w);
      out[i + 3] = Math.round(a * 255);
    }
  return out;
}

mkdirSync('icons', { recursive: true });
for (const size of [16, 32, 48, 128]) {
  writeFileSync(`icons/icon${size}.png`, png(size, draw(size)));
  console.log(`icons/icon${size}.png`);
}
