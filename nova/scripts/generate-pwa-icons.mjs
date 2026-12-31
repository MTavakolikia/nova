/**
 * Generates deterministic Nova PWA icons (192, 512, maskable 512, apple 180,
 * favicon 32) without external image dependencies. Uses a pure-Node PNG
 * encoder (RGBA + zlib) so regenerating is reproducible in CI.
 */
import { deflateSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = resolve(root, "public", "icons");
mkdirSync(outDir, { recursive: true });

function crc32(buf) {
  let c;
  const table = crc32.table ?? (crc32.table = Array.from({ length: 256 }, (_, n) => {
    c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  }));
  let crc = 0xffffffff;
  for (const byte of buf) crc = table[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function encodePng(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, y * stride + stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function lerp(a, b, t) {
  return Math.round(a + (b - a) * t);
}

function inPolygon(px, py, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i][0], yi = pts[i][1];
    const xj = pts[j][0], yj = pts[j][1];
    if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function drawIcon(size, { maskable = false } = {}) {
  const rgba = Buffer.alloc(size * size * 4);
  const pad = maskable ? 0.0 : 0; // full-bleed gradient; glyph stays in safe zone for maskable
  const safe = maskable ? 0.28 : 0.18;
  // Stylized "N": two vertical bars and a diagonal, defined in normalized coords.
  const stroke = maskable ? 0.095 : 0.11;
  const left = 0.5 - safe + 0.04;
  const right = 0.5 + safe - 0.04;
  const top = 0.5 - safe + 0.02;
  const bottom = 0.5 + safe - 0.02;
  const bars = [
    [[left, top], [left + stroke, top], [left + stroke, bottom], [left, bottom]],
    [[right - stroke, top], [right, top], [right, bottom], [right - stroke, bottom]],
    [[left + stroke * 0.4, top], [left + stroke * 1.15, top], [right - stroke * 0.35, bottom], [right - stroke * 1.1, bottom]],
  ];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const nx = (x + 0.5) / size;
      const ny = (y + 0.5) / size;
      const t = Math.min(1, Math.max(0, (nx + ny) / 2));
      let r = lerp(99, 67, t);
      let g = lerp(102, 56, t);
      let b = lerp(241, 202, t);
      // Soft top-left highlight
      const glow = Math.max(0, 1 - Math.hypot(nx - 0.25, ny - 0.2) * 1.5);
      r = Math.min(255, Math.round(r + glow * 55));
      g = Math.min(255, Math.round(g + glow * 55));
      b = Math.min(255, Math.round(b + glow * 40));
      // Rounded square mask for non-maskable icons
      if (!maskable) {
        const radius = 0.22;
        const dx = Math.max(radius - nx, 0, nx - (1 - radius));
        const dy = Math.max(radius - ny, 0, ny - (1 - radius));
        if (Math.hypot(dx, dy) > radius) {
          r = 0; g = 0; b = 0;
        }
      }
      let alpha = 255;
      if (!maskable) {
        const radius = 0.22;
        const dx = Math.max(radius - nx, 0, nx - (1 - radius));
        const dy = Math.max(radius - ny, 0, ny - (1 - radius));
        const edge = Math.hypot(dx, dy) - radius;
        if (edge > 0.0015) alpha = 0;
        else if (edge > -0.0015) alpha = Math.round(Math.min(1, Math.max(0, (0.0015 - edge) / 0.003)) * 255);
      }
      // Glyph
      if (bars.some((poly) => inPolygon(nx, ny, poly))) {
        r = 255; g = 255; b = 255;
      }
      const i = (y * size + x) * 4;
      rgba[i] = r;
      rgba[i + 1] = g;
      rgba[i + 2] = b;
      rgba[i + 3] = alpha;
    }
  }
  return encodePng(size, size, rgba);
}

const targets = [
  ["icon-192.png", 192, {}],
  ["icon-512.png", 512, {}],
  ["icon-maskable-512.png", 512, { maskable: true }],
  ["apple-touch-icon.png", 180, {}],
  ["favicon-32.png", 32, {}],
];
for (const [name, size, opts] of targets) {
  writeFileSync(resolve(outDir, name), drawIcon(size, opts));
}
writeFileSync(
  resolve(root, "public", "favicon.svg"),
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#6366f1"/><stop offset="1" stop-color="#4338ca"/></linearGradient></defs><rect width="64" height="64" rx="14" fill="url(#g)"/><path d="M19 45V19h6l14 17V19h6v26h-6L25 28v17z" fill="#fff"/></svg>\n`
);
console.log(`Generated ${targets.length} PWA icons in public/icons`);
