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
        // Dibs mark (same geometry as app/src/ui/Logo.tsx): rounded lime tile, "d" ring + stem, flag.
        const rr = 8, inTile = (() => {
          const dx = Math.max(1 + rr - u, 0, u - (31 - rr)), dy = Math.max(1 + rr - v, 0, v - (31 - rr));
          return u >= 1 && u <= 31 && v >= 1 && v <= 31 && dx * dx + dy * dy <= rr * rr;
        })();
        const d = Math.hypot(u - 13.5, v - 19.6);
        const inRing = d >= 5.4 - 1.8 && d <= 5.4 + 1.8;
        const inStem = u >= 18.3 && u <= 21.9 && v >= 6.6 && v <= 26.8;
        const inFlag = u >= 21.9 && u <= 27.2 && Math.abs(v - 9.3) <= 2.7 * (1 - (u - 21.9) / 5.3);
        if (inTile) disc++;
        if (inTile && (inRing || inStem || inFlag)) mark++;
      }
      const n = S * S, a = disc / n, w = disc ? mark / disc : 0;
      // Lime tile (#a6e22e) with a near-black mark (#0f1406).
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
