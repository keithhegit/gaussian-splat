// Minimal static server for dist/ used by the Playwright webServer.
//
// It also emulates Cloudflare Pages' `_redirects` for the simple rule shapes this repo uses
// (exact paths; status 200 = rewrite, 30x = redirect), so `/m` can be tested locally.
// This is an emulation of the file's semantics, NOT of Cloudflare itself (see MOBILE.md).
//
//   node tests/serve-dist.mjs [port]
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('../dist', import.meta.url)));
const port = Number(process.argv[2] ?? 4399);

const types = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.ply': 'application/octet-stream',
};

function loadRules() {
    const file = join(root, '_redirects');
    if (!existsSync(file)) return [];
    return readFileSync(file, 'utf8')
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith('#'))
        .map((l) => {
            const [from, to, status] = l.split(/\s+/);
            return { from, to, status: Number(status ?? 302) };
        });
}
const rules = loadRules();

function send(res, status, headers, body) {
    res.writeHead(status, headers);
    res.end(body);
}

createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    let pathname = decodeURIComponent(url.pathname);

    const rule = rules.find((r) => r.from === pathname);
    if (rule) {
        if (rule.status === 200) {
            pathname = rule.to;
        } else {
            return send(res, rule.status, { Location: rule.to + url.search }, '');
        }
    }

    if (pathname === '/') pathname = '/index.html';
    const file = normalize(join(root, pathname));
    if (!file.startsWith(root + sep) || !existsSync(file) || !statSync(file).isFile()) {
        return send(res, 404, { 'Content-Type': 'text/plain' }, 'Not found');
    }
    const body = readFileSync(file);
    send(res, 200, { 'Content-Type': types[extname(file)] ?? 'application/octet-stream', 'Content-Length': body.length }, body);
}).listen(port, '127.0.0.1', () => {
    console.log(`serving ${root} on http://127.0.0.1:${port}`);
});
