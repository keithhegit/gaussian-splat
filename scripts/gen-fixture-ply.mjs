// Generates tiny, valid 3D Gaussian splat fixtures for the tests (same geometry in both formats):
//   tests/fixtures/tiny.ply  INRIA layout, binary little endian, no high-order SH
//   tests/fixtures/tiny.spz  Niantic SPZ v2 (gzip) - the format of the real catalog
//
//   node scripts/gen-fixture-ply.mjs        (npm run gen:fixture)
//
// 300 gaussians on a Fibonacci sphere (radius 1) plus a flat ring, coloured by position.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const SH_C0 = 0.28209479177387814;

const points = [];
const SPHERE_N = 240;
const golden = Math.PI * (3 - Math.sqrt(5));
for (let i = 0; i < SPHERE_N; i++) {
    const y = 1 - (i / (SPHERE_N - 1)) * 2;
    const r = Math.sqrt(1 - y * y);
    const t = golden * i;
    points.push({ p: [Math.cos(t) * r, y, Math.sin(t) * r], size: 0.09 });
}
const RING_N = 60;
for (let i = 0; i < RING_N; i++) {
    const t = (i / RING_N) * Math.PI * 2;
    points.push({ p: [Math.cos(t) * 1.6, 0, Math.sin(t) * 1.6], size: 0.07 });
}

/** colour in [0.15, 1] derived from position */
const colour = ([x, y, z]) => [0.15 + 0.85 * (x * 0.5 + 0.5), 0.15 + 0.85 * (y * 0.5 + 0.5), 0.15 + 0.85 * (z * 0.5 + 0.5)];

const here = dirname(fileURLToPath(import.meta.url));
const outDir = resolve(here, '../tests/fixtures');
mkdirSync(outDir, { recursive: true });

// ------------------------------------------------------------------ PLY
{
    const props = [
        'x', 'y', 'z',
        'f_dc_0', 'f_dc_1', 'f_dc_2',
        'opacity',
        'scale_0', 'scale_1', 'scale_2',
        'rot_0', 'rot_1', 'rot_2', 'rot_3',
    ];
    const logit = (p) => Math.log(p / (1 - p));
    const dc = (c) => (c - 0.5) / SH_C0;

    const header =
        'ply\n' +
        'format binary_little_endian 1.0\n' +
        `element vertex ${points.length}\n` +
        props.map((n) => `property float ${n}\n`).join('') +
        'end_header\n';
    const headerBytes = Buffer.from(header, 'ascii');
    const body = Buffer.alloc(points.length * props.length * 4);
    let o = 0;
    const put = (v) => {
        body.writeFloatLE(v, o);
        o += 4;
    };
    for (const { p, size } of points) {
        put(p[0]); put(p[1]); put(p[2]);
        const [r, g, b] = colour(p);
        put(dc(r)); put(dc(g)); put(dc(b));
        put(logit(0.9));
        const s = Math.log(size);
        put(s); put(s); put(s);
        put(1); put(0); put(0); put(0); // identity quaternion (w x y z)
    }
    const out = resolve(outDir, 'tiny.ply');
    writeFileSync(out, Buffer.concat([headerBytes, body]));
    console.log(`wrote ${out} (${headerBytes.length + body.length} bytes, ${points.length} gaussians)`);
}

// ------------------------------------------------------------------ SPZ (v2)
{
    const FRACTIONAL_BITS = 12;
    const n = points.length;
    const header = Buffer.alloc(16);
    header.writeUInt32LE(0x5053474e, 0); // 'NGSP'
    header.writeUInt32LE(2, 4); // version
    header.writeUInt32LE(n, 8);
    header.writeUInt8(0, 12); // SH degree
    header.writeUInt8(FRACTIONAL_BITS, 13);
    header.writeUInt8(0, 14); // flags
    header.writeUInt8(0, 15);

    const positions = Buffer.alloc(n * 9);
    const alphas = Buffer.alloc(n);
    const colors = Buffer.alloc(n * 3);
    const scales = Buffer.alloc(n * 3);
    const rotations = Buffer.alloc(n * 3);
    points.forEach(({ p, size }, i) => {
        for (let j = 0; j < 3; j++) {
            const fixed = Math.round(p[j] * (1 << FRACTIONAL_BITS)) & 0xffffff; // 24-bit two's complement
            positions[i * 9 + j * 3] = fixed & 0xff;
            positions[i * 9 + j * 3 + 1] = (fixed >> 8) & 0xff;
            positions[i * 9 + j * 3 + 2] = (fixed >> 16) & 0xff;
        }
        alphas[i] = 230;
        const rgb = colour(p);
        for (let j = 0; j < 3; j++) {
            // inverse of the loader's: ((b/255 - 0.5) / 0.15) * SH_C0 + 0.5 = colour
            const b = 255 * (0.5 + ((rgb[j] - 0.5) * 0.15) / SH_C0);
            colors[i * 3 + j] = Math.max(0, Math.min(255, Math.round(b)));
            scales[i * 3 + j] = Math.max(0, Math.min(255, Math.round((Math.log(size) + 10) * 16)));
            rotations[i * 3 + j] = 128; // xyz ~ 0 -> identity quaternion
        }
    });
    const raw = Buffer.concat([header, positions, alphas, colors, scales, rotations]);
    const gz = gzipSync(raw, { level: 9 });
    const out = resolve(outDir, 'tiny.spz');
    writeFileSync(out, gz);
    console.log(`wrote ${out} (${gz.length} bytes gzip, ${raw.length} raw, ${n} gaussians)`);
}
