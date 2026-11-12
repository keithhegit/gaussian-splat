import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { SCENES, SCENE_URLS, formatSize, getScene } from '../../src/scenes';

const read = (rel: string) => readFileSync(fileURLToPath(new URL(`../../${rel}`, import.meta.url)), 'utf8');

/** The 8 scenes shipped before the mobile work: keys + URLs + titles must never change. */
const ORIGINAL_8: Array<[string, string, string]> = [
    ['cthulhu_hall', 'Cthulhu Hall', 'https://glb.keithhe.com/ar/spz/cthulhu_hall.spz'],
    ['planet', 'Planet', 'https://glb.keithhe.com/ar/spz/planet.spz'],
    ['color-trees', 'Color Trees', 'https://glb.keithhe.com/ar/spz/color-trees.spz'],
    ['game-snow', 'Game Snow', 'https://glb.keithhe.com/ar/spz/game-snow.spz'],
    ['sci-fi-pryamid', 'Sci‑Fi Pryamid', 'https://glb.keithhe.com/ar/spz/sci-fi-pryamid.spz'],
    ['throne', 'Throne', 'https://glb.keithhe.com/ar/spz/throne.spz'],
    ['wedding', 'Wedding', 'https://glb.keithhe.com/ar/spz/wedding.spz'],
    ['xmas_tree', 'Xmas Tree', 'https://glb.keithhe.com/ar/spz/xmas_tree.spz'],
];

test.describe('shared scene catalog', () => {
    test('keeps the 8 original scenes (keys, titles, .spz URLs, thumbs)', () => {
        for (const [key, title, url] of ORIGINAL_8) {
            const s = getScene(key);
            expect(s, key).toBeDefined();
            expect(s?.title).toBe(title);
            expect(s?.url).toBe(url);
            expect(s?.thumb).toBe(`https://glb.keithhe.com/ar/spz/pic/${key}.png`);
            expect(SCENE_URLS[key]).toBe(url);
        }
        // original order is preserved, new entries are only appended
        expect(SCENES.slice(0, 8).map((s) => s.key)).toEqual(ORIGINAL_8.map(([k]) => k));
    });

    test('appends ancient_town without a thumbnail (its pic/ PNG is 404 on R2)', () => {
        const s = getScene('ancient_town');
        expect(s?.title).toBe('Ancient Town');
        expect(s?.url).toBe('https://glb.keithhe.com/ar/spz/ancient_town.spz');
        expect(s?.thumb).toBeUndefined();
        expect(SCENES).toHaveLength(9);
    });

    test('keys are unique and sizes are in the documented 28–31 MB range', () => {
        expect(new Set(SCENES.map((s) => s.key)).size).toBe(SCENES.length);
        for (const s of SCENES) {
            expect(s.sizeBytes).toBeGreaterThan(28_000_000);
            expect(s.sizeBytes).toBeLessThan(31_500_000);
        }
    });

    test('formatSize', () => {
        expect(formatSize(28848471)).toBe('29 MB');
        expect(formatSize(1_500_000)).toBe('1.5 MB');
        expect(formatSize(0)).toBe('');
        expect(formatSize(Number.NaN)).toBe('');
    });

    test('portal index.html cards + selector stay in sync with the catalog', () => {
        const html = read('index.html');
        for (const s of SCENES) {
            expect(html, `card for ${s.key}`).toContain(`data-scene="${s.key}"`);
            expect(html, `title for ${s.key}`).toContain(`<div class="scene-card__title">${s.title}</div>`);
            expect(html, `option for ${s.key}`).toContain(`<option value="${s.key}">${s.title}</option>`);
            if (s.thumb) expect(html).toContain(`--scene-bg: url('${s.thumb}')`);
        }
        const cards = html.match(/class="scene-card( is-active)?"/g) ?? [];
        expect(cards).toHaveLength(SCENES.length);
    });

    test('portal page links to the mobile viewer', () => {
        expect(read('index.html')).toMatch(/<a[^>]+href="\.\/mobile\.html"[^>]*>[^<]*手机预览 Mobile<\/a>/);
    });

    test('XRManager uses the shared catalog instead of a private map', () => {
        const src = read('src/XRManager.ts');
        expect(src).toContain("from './scenes'");
        expect(src).not.toContain('glb.keithhe.com/ar/spz');
    });

    test('public/scenes.json mirrors src/scenes.ts (run `npm run gen:scenes` if this fails)', () => {
        const json = JSON.parse(read('public/scenes.json')) as { scenes: unknown };
        expect(json.scenes).toEqual(JSON.parse(JSON.stringify(SCENES)));
    });

    test('_redirects rewrites /m to mobile.html and normalises trailing slashes', () => {
        const rules = read('public/_redirects')
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter((l) => l && !l.startsWith('#'))
            .map((l) => l.split(/\s+/));
        expect(rules).toContainEqual(['/m', '/mobile.html', '200']);
        expect(rules).toContainEqual(['/m/', '/m', '301']);
        expect(rules).toContainEqual(['/mobile/', '/mobile', '301']);
    });
});
