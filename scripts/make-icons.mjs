// Generates the extension's PNG icons (an orange disc with a white bird-wing mark) with no dependencies.
import { deflateSync } from "node:zlib";
import { writeFileSync } from "node:fs";

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
  return Buffer.concat([len, td, c]);
};

function icon(size) {
  const S = 4; // supersampling
  const rows = [];
  for (let y = 0; y < size; y++) {
    const row = [0];
    for (let x = 0; x < size; x++) {
      let disc = 0, mark = 0;
      for (let sy = 0; sy < S; sy++) for (let sx = 0; sx < S; sx++) {
        const u = ((x + (sx + 0.5) / S) / size) * 32, v = ((y + (sy + 0.5) / S) / size) * 32;
        const inDisc = (u - 16) ** 2 + (v - 16) ** 2 <= 15 ** 2;
        // wing: region between two arcs
        const inWing = inDisc && (u - 22) ** 2 + (v - 24) ** 2 <= 12 ** 2 && (u - 25) ** 2 + (v - 28) ** 2 > 11 ** 2 && v < 22 && u > 8;
        if (inDisc) disc++;
        if (inWing) mark++;
      }
      const n = S * S, a = disc / n, w = mark / n;
      // Lime disc (#a6e22e) with a near-black mark (#0f1406), matching the app logo.
      const r = Math.round(0xa6 * (1 - w) + 0x0f * w), g = Math.round(0xe2 * (1 - w) + 0x14 * w), b = Math.round(0x2e * (1 - w) + 0x06 * w);
      row.push(r, g, b, Math.round(a * 255));
    }
    rows.push(Buffer.from(row));
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(Buffer.concat(rows))), chunk("IEND", Buffer.alloc(0))]);
}

for (const s of [16, 48, 128]) writeFileSync(new URL(`../app/extension/icons/icon${s}.png`, import.meta.url), icon(s));
console.log("icons written");
