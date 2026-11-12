import { expect, test, type Page } from '@playwright/test';
import {
    FIXTURE_PLY_URL,
    Touch,
    installRoutes,
    installXRMock,
    pageErrorsOf,
    screenshotPath,
    serveTinySpzFor,
    trackErrors,
    viewerState,
    waitForReady,
    xrMockState,
} from './helpers';
import { SCENES, getScene } from '../../src/scenes';

const fixtureQuery = `?url=${encodeURIComponent(FIXTURE_PLY_URL)}`;

const dist = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** Center of the viewport (touch gestures start here, away from the HUD buttons). */
function center(page: Page) {
    const v = page.viewportSize();
    if (!v) throw new Error('no viewport');
    return { x: v.width / 2, y: v.height / 2 };
}

async function openFixture(page: Page) {
    await page.goto(`/mobile.html${fixtureQuery}`);
    await waitForReady(page);
}

test.describe('catalog', () => {
    test('/mobile.html lists every catalog scene with thumbs, sizes and tap-sized cards', async ({ page }, testInfo) => {
        const errors = trackErrors(page);
        await installRoutes(page);
        await page.goto('/mobile.html');

        const list = page.getByTestId('scene-list');
        await expect(list).toBeVisible();
        const cards = page.getByTestId('scene-card');
        await expect(cards).toHaveCount(SCENES.length);

        for (const s of SCENES) {
            const card = page.locator(`[data-testid=scene-card][data-scene="${s.key}"]`);
            await expect(card).toContainText(s.title);
            await expect(card).toContainText('约');
            // Thumbnails are <img> elements; scenes without a thumb fall back to a CSS gradient.
            await expect(card.locator('img')).toHaveCount(s.thumb ? 1 : 0);
            const box = await card.boundingBox();
            expect(box?.height ?? 0, `${s.key} tap target height`).toBeGreaterThanOrEqual(44);
            expect(box?.width ?? 0, `${s.key} tap target width`).toBeGreaterThanOrEqual(44);
        }
        expect(getScene('ancient_town')?.thumb).toBeUndefined();

        // wait for thumbs to decode so the screenshot is representative
        await page.waitForFunction(() => Array.from(document.images).every((i) => i.complete));
        // no horizontal overflow on a phone-sized viewport
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        expect(overflow).toBeLessThanOrEqual(0);

        await page.screenshot({ path: screenshotPath(testInfo, 'catalog') });
        expect(pageErrorsOf(errors)).toEqual([]);
    });

    test('/m is rewritten to the mobile page; /m/ redirects to /m (local _redirects emulation)', async ({ page }) => {
        const errors = trackErrors(page);
        await installRoutes(page);

        await page.goto('/m');
        expect(new URL(page.url()).pathname).toBe('/m');
        await expect(page.getByTestId('scene-card')).toHaveCount(SCENES.length);

        await page.goto('/m/');
        expect(new URL(page.url()).pathname).toBe('/m');
        await expect(page.getByTestId('scene-card')).toHaveCount(SCENES.length);
        expect(pageErrorsOf(errors)).toEqual([]);
    });

    test('portal page shows a tappable mobile link and keeps the carousel', async ({ page }, testInfo) => {
        await installRoutes(page);
        await page.goto('/index.html');
        const link = page.locator('#mobile-link');
        await expect(link).toBeVisible();
        await page.waitForFunction(() => Array.from(document.images).every((i) => i.complete));
        await page.screenshot({ path: screenshotPath(testInfo, 'portal') });
        await expect(link).toHaveText('手机预览 Mobile');
        await expect(link).toHaveAttribute('href', './mobile.html');
        // tap target (visible pill + ::before hit area) is at least 44px tall
        const hit = await link.evaluate((el) => {
            const before = getComputedStyle(el, '::before');
            return parseFloat(getComputedStyle(el).height) + Math.abs(parseFloat(before.top)) + Math.abs(parseFloat(before.bottom));
        });
        expect(hit).toBeGreaterThanOrEqual(44);
        await expect(page.locator('#scene-carousel .scene-card')).toHaveCount(SCENES.length);
        await Promise.all([page.waitForURL(/mobile\.html$/), link.click()]);
        await expect(page.getByTestId('scene-list')).toBeVisible();
    });
});

test.describe('portal regression', () => {
    test('portal carousel flow is unchanged: card tap hides the carousel and shows the loading splash', async ({ page }) => {
        await installRoutes(page); // the real catalog .spz is never fetched in tests (404)
        await page.goto('/index.html');
        const selection = page.locator('#scene-selection-screen');
        const loading = page.locator('#loading-screen');
        await expect(selection).toBeVisible();
        await expect(loading).toBeHidden();
        await expect(page.locator('#start-ar')).toHaveCount(1); // AR start prompt still present (shown after load)
        await expect(page.locator('#scene-selector option')).toHaveCount(SCENES.length);

        // the new ancient_town card is reachable in the carousel and is picked up through the shared catalog
        await expect(page.locator('.scene-card[data-scene="ancient_town"]')).toHaveCount(1);

        const requested: string[] = [];
        page.on('request', (r) => requested.push(r.url()));
        await page.locator('.scene-card[data-scene="cthulhu_hall"]').click({ position: { x: 40, y: 80 } });
        await expect(selection).toBeHidden();
        await expect(loading).toBeVisible();
        await expect(page.locator('.loading-text')).toContainText('平行宇宙正在加载中');
        // XRManager resolved the key through the shared catalog (src/scenes.ts) to the same R2 URL as before
        await expect.poll(() => requested.includes('https://glb.keithhe.com/ar/spz/cthulhu_hall.spz')).toBe(true);
    });
});

test.describe('loading', () => {
    test('?url= loads the fixture .ply: progress UI, canvas, splats, defaults, no errors', async ({ page }, testInfo) => {
        const errors = trackErrors(page);
        await installRoutes(page, { fixtureDelayMs: 600 });
        await page.addInitScript(() => {
            // record every progress/phase text so the test can assert the loading UI really appeared
            const seen = { files: new Set<string>(), titles: new Set<string>(), details: new Set<string>(), nows: new Set<string>() };
            (window as unknown as { __seen: typeof seen }).__seen = seen;
            const tick = () => {
                const q = (id: string) => document.getElementById(id);
                const f = q('loading-file')?.textContent;
                if (f) seen.files.add(f);
                const t = q('loading-title')?.textContent;
                if (t) seen.titles.add(t);
                const d = q('loading-detail')?.textContent;
                if (d) seen.details.add(d);
                const n = q('progress')?.getAttribute('aria-valuenow');
                if (n !== null && n !== undefined) seen.nows.add(n);
            };
            new MutationObserver(tick).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
        });

        await page.goto(`/mobile.html${fixtureQuery}`);

        // loading panel with file name + determinate progress bar is visible while the (delayed) download runs
        const panel = page.getByTestId('loading-panel');
        await expect(panel).toBeVisible();
        await expect(page.getByTestId('loading-file')).toHaveText('tiny.ply');
        await expect(page.getByTestId('progress')).toBeVisible();
        await expect(page.getByTestId('progress')).toHaveAttribute('role', 'progressbar');

        await waitForReady(page);
        await expect(panel).toBeHidden();

        const seen = await page.evaluate(() => {
            const s = (window as unknown as { __seen: Record<string, Set<string>> }).__seen;
            return Object.fromEntries(Object.entries(s).map(([k, v]) => [k, Array.from(v)]));
        });
        expect(seen.files).toContain('tiny.ply');
        expect(seen.titles).toContain('正在下载…');
        // determinate numeric progress was published (0 at start, then up to 99/100 on completion)
        expect(seen.nows.length).toBeGreaterThan(0);
        expect(seen.details.some((d) => /%/.test(d))).toBe(true);

        // canvas visible and non-empty
        const canvas = page.locator('canvas.viewer-canvas');
        await expect(canvas).toBeVisible();
        await expect(canvas).toHaveCount(1);
        const size = await canvas.evaluate((c: HTMLCanvasElement) => ({ w: c.width, h: c.height }));
        expect(size.w).toBeGreaterThan(0);
        expect(size.h).toBeGreaterThan(0);

        // performance defaults
        const profile = await page.evaluate(() => (window as unknown as { __mobileDebug: { profile: Record<string, unknown> } }).__mobileDebug.profile);
        expect(profile).toMatchObject({ phone: true, shDegree: 0, antialias: false });
        const st = await viewerState(page);
        expect(st.hasSplat).toBe(true);
        expect(st.splatCount).toBe(300);
        expect(st.running).toBe(true);
        expect(st.pixelRatio).toBeLessThanOrEqual(1.5);
        expect(Number.isFinite(st.distance) && st.distance > 0).toBe(true);
        await expect(page.locator('#hud-title')).toHaveText('tiny.ply');

        // let a few frames render, then screenshot
        await page.waitForTimeout(800);
        await page.screenshot({ path: screenshotPath(testInfo, 'viewer') });

        expect(pageErrorsOf(errors)).toEqual([]);
    });

    test('picking a catalog scene loads the real catalog format (.spz) and switching scenes keeps one canvas', async ({ page }) => {
        const errors = trackErrors(page);
        await installRoutes(page);
        const planet = getScene('planet')!;
        const throne = getScene('throne')!;
        await serveTinySpzFor(page, planet.url, { delayMs: 300 });
        await serveTinySpzFor(page, throne.url);

        await page.goto('/mobile.html');
        await page.locator('[data-testid=scene-card][data-scene=planet]').click();
        await expect(page.getByTestId('loading-file')).toHaveText('planet.spz');
        await expect(page.getByTestId('loading-size')).toHaveText('约 31 MB'); // approximate catalog size is shown
        await waitForReady(page);
        expect(new URL(page.url()).searchParams.get('scene')).toBe('planet');
        expect((await viewerState(page)).splatCount).toBe(300);

        // back to list, pick another scene: previous viewer is disposed, a single canvas remains
        await page.locator('#btn-back').click();
        await expect(page.getByTestId('scene-list')).toBeVisible();
        expect(new URL(page.url()).search).toBe('');
        await page.locator('[data-testid=scene-card][data-scene=throne]').click();
        await waitForReady(page);
        await expect(page.locator('canvas.viewer-canvas')).toHaveCount(1);
        await expect(page.locator('#hud-title')).toHaveText('throne.spz');
        expect((await viewerState(page)).splatCount).toBe(300);

        // Android/browser back returns to the list
        await page.goBack();
        await expect(page.getByTestId('scene-list')).toBeVisible();
        expect(pageErrorsOf(errors)).toEqual([]);
    });

    test('?scene=<key> auto-loads that scene', async ({ page }) => {
        const errors = trackErrors(page);
        await installRoutes(page);
        await serveTinySpzFor(page, getScene('wedding')!.url);
        await page.goto('/mobile.html?scene=wedding');
        await waitForReady(page);
        await expect(page.locator('#hud-title')).toHaveText('wedding.spz');
        expect(pageErrorsOf(errors)).toEqual([]);
    });

    test('HTTP failure shows a clear message with retry and back-to-list actions', async ({ page }) => {
        const errors = trackErrors(page);
        await installRoutes(page); // every catalog .spz is 404 by default
        await page.goto('/mobile.html?scene=planet');

        const panel = page.getByTestId('load-error');
        await expect(panel).toBeVisible();
        await expect(page.getByTestId('load-error-message')).toContainText('404');
        await expect(panel).toContainText('planet.spz');
        await expect(page.locator('canvas.viewer-canvas')).toHaveCount(1); // canvas exists but is covered by the panel

        // retry hits the (still 404) server again and lands on the same error
        await page.locator('#btn-retry').click();
        await expect(panel).toBeVisible();

        await page.locator('#btn-error-back').click();
        await expect(page.getByTestId('scene-list')).toBeVisible();
        await expect(panel).toBeHidden();

        // the list still works after an error
        await serveTinySpzFor(page, getScene('planet')!.url);
        await page.locator('[data-testid=scene-card][data-scene=planet]').click();
        await waitForReady(page);

        // Failed fetches are logged by Chromium as "Failed to load resource" console errors; those are the
        // expected consequence of the intentional 404s above and are the only errors allowed here.
        const unexpected = pageErrorsOf(errors).filter((e) => !/Failed to load resource: the server responded with a status of 404/.test(e));
        expect(unexpected).toEqual([]);
    });

    test('network failure shows an error (not a hang) and a corrupt file is reported', async ({ page }) => {
        await installRoutes(page);
        await page.route('https://glb.keithhe.com/ar/spz/throne.spz', (r) => r.abort('failed'));
        await page.goto('/mobile.html?scene=throne');
        await expect(page.getByTestId('load-error')).toBeVisible();
        await expect(page.getByTestId('load-error-message')).toContainText('无法下载');
        await page.locator('#btn-error-back').click();

        // garbage bytes served as .spz -> parse failure is surfaced, UI is not stuck on "loading"
        await page.route('https://glb.keithhe.com/ar/spz/planet.spz', (r) =>
            r.fulfill({ status: 200, contentType: 'application/gzip', headers: { 'access-control-allow-origin': '*' }, body: Buffer.from('not a splat file at all') })
        );
        await page.locator('[data-testid=scene-card][data-scene=planet]').click();
        await expect(page.getByTestId('load-error')).toBeVisible({ timeout: 20_000 });
        await expect(page.locator('#btn-error-back')).toBeVisible();
        await page.locator('#btn-error-back').click();
        await expect(page.getByTestId('scene-list')).toBeVisible();
    });

    test('invalid query params are reported on the list screen', async ({ page }) => {
        await installRoutes(page);
        for (const [q, msg] of [
            ['?scene=does-not-exist', '未找到场景'],
            [`?url=${encodeURIComponent('http://example.com/a.ply')}`, '仅支持 https'],
            [`?url=${encodeURIComponent('https://example.com/readme.txt')}`, '无法识别文件格式'],
        ] as const) {
            await page.goto(`/mobile.html${q}`);
            await expect(page.getByTestId('list-error')).toContainText(msg);
            await expect(page.getByTestId('scene-list')).toBeVisible();
        }
    });

    test('cancel during download returns to the list and the late response is ignored', async ({ page }) => {
        const errors = trackErrors(page);
        await installRoutes(page, { fixtureDelayMs: 1500 });
        await page.goto(`/mobile.html${fixtureQuery}`);
        await expect(page.getByTestId('loading-panel')).toBeVisible();
        await page.locator('#btn-cancel').click();
        await expect(page.getByTestId('scene-list')).toBeVisible();
        await page.waitForTimeout(2000); // the delayed fixture response arrives now
        await expect(page.getByTestId('scene-list')).toBeVisible();
        expect(await page.evaluate(() => document.body.dataset.state)).toBe('list');
        expect(pageErrorsOf(errors).filter((e) => !/net::ERR_ABORTED|Failed to load resource/.test(e))).toEqual([]);
    });
});

test.describe('interaction', () => {
    test('mouse orbit, pan and wheel zoom do not crash and move the camera', async ({ page }) => {
        const errors = trackErrors(page);
        await installRoutes(page);
        await openFixture(page);
        const c = center(page);

        const before = await viewerState(page);
        await page.mouse.move(c.x, c.y);
        await page.mouse.down();
        await page.mouse.move(c.x + 120, c.y + 40, { steps: 8 });
        await page.mouse.up();
        await expect.poll(async () => dist((await viewerState(page)).camera, before.camera)).toBeGreaterThan(0.05);

        const afterOrbit = await viewerState(page);
        await page.mouse.wheel(0, -400);
        await expect.poll(async () => (await viewerState(page)).distance).toBeLessThan(afterOrbit.distance);

        const afterZoom = await viewerState(page);
        await page.mouse.move(c.x, c.y);
        await page.mouse.down({ button: 'right' });
        await page.mouse.move(c.x - 80, c.y + 60, { steps: 6 });
        await page.mouse.up({ button: 'right' });
        await expect.poll(async () => dist((await viewerState(page)).target, afterZoom.target)).toBeGreaterThan(0.005);

        await expect(page.locator('canvas.viewer-canvas')).toBeVisible();
        expect(pageErrorsOf(errors)).toEqual([]);
    });

    test('touch: one-finger orbit, pinch dolly, two-finger pan', async ({ page }) => {
        const errors = trackErrors(page);
        await installRoutes(page);
        await openFixture(page);
        const touch = await Touch.create(page);
        const c = center(page);

        // one finger -> orbit (camera moves, target stays)
        const s0 = await viewerState(page);
        await touch.drag({ x: c.x - 60, y: c.y }, { x: c.x + 60, y: c.y + 30 });
        await expect.poll(async () => dist((await viewerState(page)).camera, s0.camera)).toBeGreaterThan(0.05);
        const s1 = await viewerState(page);
        expect(dist(s1.target, s0.target)).toBeLessThan(1e-6);

        // pinch out (fingers move apart) -> dolly in (distance shrinks)
        await touch.twoFinger(
            [{ x: c.x - 20, y: c.y }, { x: c.x - 110, y: c.y }],
            [{ x: c.x + 20, y: c.y }, { x: c.x + 110, y: c.y }]
        );
        await expect.poll(async () => (await viewerState(page)).distance).toBeLessThan(s1.distance * 0.95);

        // pinch in -> dolly out
        const s2 = await viewerState(page);
        await touch.twoFinger(
            [{ x: c.x - 110, y: c.y }, { x: c.x - 25, y: c.y }],
            [{ x: c.x + 110, y: c.y }, { x: c.x + 25, y: c.y }]
        );
        await expect.poll(async () => (await viewerState(page)).distance).toBeGreaterThan(s2.distance * 1.05);

        // two fingers moving together -> pan (target moves)
        const s3 = await viewerState(page);
        await touch.twoFinger(
            [{ x: c.x - 40, y: c.y }, { x: c.x - 40, y: c.y - 90 }],
            [{ x: c.x + 40, y: c.y }, { x: c.x + 40, y: c.y - 90 }]
        );
        await expect.poll(async () => dist((await viewerState(page)).target, s3.target)).toBeGreaterThan(0.005);

        await expect(page.locator('canvas.viewer-canvas')).toBeVisible();
        expect(pageErrorsOf(errors)).toEqual([]);
    });

    test('flip and reset buttons work; hidden tab pauses rendering and visible resumes it', async ({ page }) => {
        const errors = trackErrors(page);
        await installRoutes(page);
        await openFixture(page);

        await page.locator('#btn-flip').click();
        expect((await viewerState(page)).flipped).toBe(true);
        await page.locator('#btn-flip').click();
        expect((await viewerState(page)).flipped).toBe(false);

        const c = center(page);
        await page.mouse.move(c.x, c.y);
        await page.mouse.down();
        await page.mouse.move(c.x + 100, c.y, { steps: 5 });
        await page.mouse.up();
        const moved = await viewerState(page);
        await page.locator('#btn-reset').click();
        const reset = await viewerState(page);
        expect(dist(reset.camera, moved.camera)).toBeGreaterThan(0.01);

        const setHidden = (hidden: boolean) =>
            page.evaluate((h) => {
                Object.defineProperty(document, 'hidden', { configurable: true, get: () => h });
                document.dispatchEvent(new Event('visibilitychange'));
            }, hidden);
        await setHidden(true);
        expect((await viewerState(page)).running).toBe(false);
        await setHidden(false);
        expect((await viewerState(page)).running).toBe(true);
        expect(pageErrorsOf(errors)).toEqual([]);
    });
});

test.describe('WebXR entry (mocked navigator.xr)', () => {
    test('no navigator.xr (iOS Safari): buttons hidden, explanatory message shown, orbit still works', async ({ page }) => {
        const errors = trackErrors(page);
        await installRoutes(page);
        await installXRMock(page, { vr: false, ar: false, present: false });
        await openFixture(page);

        await expect(page.getByTestId('xr-note')).toBeVisible();
        await expect(page.getByTestId('xr-note')).toContainText('iOS Safari 不支持沉浸式 WebXR');
        await expect(page.getByTestId('xr-note')).toContainText('Android Chrome（需 ARCore）');
        await expect(page.getByTestId('btn-vr')).toBeHidden();
        await expect(page.getByTestId('btn-ar')).toBeHidden();
        await expect(page.locator('#xr-bar')).toBeHidden();
        expect(pageErrorsOf(errors)).toEqual([]);
    });

    test('navigator.xr present but neither mode supported: same fallback message', async ({ page }) => {
        await installRoutes(page);
        await installXRMock(page, { vr: false, ar: false });
        await openFixture(page);
        await expect(page.getByTestId('xr-note')).toContainText('iOS Safari 不支持沉浸式 WebXR');
        await expect(page.getByTestId('btn-vr')).toBeHidden();
        await expect(page.getByTestId('btn-ar')).toBeHidden();
    });

    test('only the supported mode gets a button', async ({ page }) => {
        await installRoutes(page);
        await installXRMock(page, { vr: true, ar: false });
        await openFixture(page);
        await expect(page.getByTestId('btn-vr')).toBeVisible();
        await expect(page.getByTestId('btn-ar')).toBeHidden();
        await expect(page.getByTestId('xr-note')).toBeHidden();
    });

    test('VR: click enters a session from a user gesture, places the splat in front, exit returns to orbit', async ({ page }) => {
        const errors = trackErrors(page);
        await installRoutes(page);
        await installXRMock(page, { vr: true, ar: true });
        await openFixture(page);

        const orbitBefore = await viewerState(page);
        await expect(page.getByTestId('btn-vr')).toBeVisible();
        await expect(page.getByTestId('btn-ar')).toBeVisible();
        await page.getByTestId('btn-vr').click();

        await expect.poll(async () => page.evaluate(() => document.body.dataset.xr)).toBe('immersive-vr');
        const mock = await xrMockState(page);
        expect(mock.calls).toHaveLength(1);
        expect(mock.calls[0].mode).toBe('immersive-vr');
        expect(mock.calls[0].init.optionalFeatures).toContain('local-floor');
        expect(mock.lastActivation, 'requestSession must run inside the click gesture').toBe(true);
        expect(mock.refSpaces).toContain('local-floor');

        const inXR = await viewerState(page);
        expect(inXR.inXR).toBe(true);
        expect(inXR.xrUsesFloor).toBe(true);
        // placed ~2 m in front (-z) of the viewer, scaled to ~3 m, resting on the floor
        const [px, py, pz] = inXR.splatPosition!;
        expect(pz).toBeLessThan(-1);
        expect(pz).toBeGreaterThan(-3);
        expect(Math.abs(px)).toBeLessThan(0.5);
        expect(py).toBeGreaterThan(0); // bounds bottom is on the floor => positive offset for a centred splat
        expect(inXR.splatScale).toBeGreaterThan(0.5);
        expect(inXR.splatScale).toBeLessThan(3);
        await expect(page.getByTestId('btn-xr-exit')).toBeVisible();

        // exit: back to the touch-orbit view
        await page.getByTestId('btn-xr-exit').click();
        await expect.poll(async () => page.evaluate(() => document.body.dataset.xr)).toBe('none');
        await expect(page.getByTestId('btn-xr-exit')).toBeHidden();
        const after = await viewerState(page);
        expect(after.inXR).toBe(false);
        expect(after.splatScale).toBe(1);
        expect(after.splatPosition).toEqual([0, 0, 0]);
        expect(dist(after.camera, orbitBefore.camera)).toBeLessThan(1e-3);
        expect(after.running).toBe(true);
        await expect(page.locator('#hud')).toBeVisible();

        // touch/mouse orbit works again after the session
        const c = center(page);
        await page.mouse.move(c.x, c.y);
        await page.mouse.down();
        await page.mouse.move(c.x + 100, c.y + 20, { steps: 6 });
        await page.mouse.up();
        await expect.poll(async () => dist((await viewerState(page)).camera, after.camera)).toBeGreaterThan(0.05);

        // and VR can be entered a second time
        await page.getByTestId('btn-vr').click();
        await expect.poll(async () => page.evaluate(() => document.body.dataset.xr)).toBe('immersive-vr');
        await page.evaluate(() => (window as unknown as { __xr: { active: { end(): Promise<void> } } }).__xr.active.end());
        await expect.poll(async () => page.evaluate(() => document.body.dataset.xr)).toBe('none');

        expect(pageErrorsOf(errors)).toEqual([]);
    });

    test('AR without hit-test: splat is placed ~1.5 m in front; session requested with optional hit-test + dom-overlay', async ({ page }) => {
        const errors = trackErrors(page);
        await installRoutes(page);
        await installXRMock(page, { vr: false, ar: true, hitTest: false });
        await openFixture(page);

        await expect(page.getByTestId('btn-vr')).toBeHidden();
        await page.getByTestId('btn-ar').click();
        await expect.poll(async () => page.evaluate(() => document.body.dataset.xr)).toBe('immersive-ar');

        const mock = await xrMockState(page);
        expect(mock.calls[0].mode).toBe('immersive-ar');
        // hit-test is optional (never required), dom-overlay lets the exit button stay on screen
        expect(mock.calls[0].init.optionalFeatures).toEqual(expect.arrayContaining(['local-floor', 'hit-test', 'dom-overlay']));
        expect((mock.calls[0].init as { requiredFeatures?: string[] }).requiredFeatures).toBeUndefined();
        expect(mock.calls[0].init.domOverlay).toBeTruthy();

        await page.waitForTimeout(300); // a few mock frames
        const st = await viewerState(page);
        expect(st.hitTest).toBe(false);
        expect(st.splatPosition![2]).toBeLessThan(-1);
        expect(st.splatPosition![2]).toBeGreaterThan(-2.2);

        await page.getByTestId('btn-xr-exit').click();
        await expect.poll(async () => page.evaluate(() => document.body.dataset.xr)).toBe('none');
        expect(pageErrorsOf(errors)).toEqual([]);
    });

    test('AR with hit-test: the splat snaps onto the first hit; local-floor rejection falls back to local', async ({ page }) => {
        const errors = trackErrors(page);
        await installRoutes(page);
        await installXRMock(page, { vr: false, ar: true, hitTest: true, localFloor: false });
        await openFixture(page);

        await page.getByTestId('btn-ar').click();
        await expect.poll(async () => page.evaluate(() => document.body.dataset.xr)).toBe('immersive-ar');
        const st0 = await viewerState(page);
        expect(st0.xrUsesFloor).toBe(false); // fell back to `local`

        // Mock hit is at (0.25, -0.4, -1.1). The fixture is symmetric around the origin (x/z in [-1.6, 1.6],
        // y in [-1, 1]), so after snapping: x ~ 0.25, z ~ -1.1 and the bottom (y = -1 * scale) rests on y = -0.4.
        // (Without hit-test the splat would stay at x ~ 0, z ~ -1.5.)
        await expect.poll(async () => (await viewerState(page)).hitTest).toBe(true);
        await expect.poll(async () => (await viewerState(page)).splatPosition?.[0] ?? 0).toBeCloseTo(0.25, 1);
        const hit = await viewerState(page);
        expect(hit.splatPosition![2]).toBeCloseTo(-1.1, 1);
        expect(hit.splatPosition![1]).toBeCloseTo(-0.4 + hit.splatScale!, 1);
        const mock = await xrMockState(page);
        expect(mock.refSpaces).toContain('local-floor'); // was probed first
        expect(mock.refSpaces).toContain('local'); // then three.js used the fallback
        expect(mock.refSpaces).toContain('viewer');

        await page.evaluate(() => (window as unknown as { __xr: { active: { end(): Promise<void> } } }).__xr.active.end());
        await expect.poll(async () => page.evaluate(() => document.body.dataset.xr)).toBe('none');
        expect(pageErrorsOf(errors)).toEqual([]);
    });

    test('requestSession rejection shows the error text and leaves the UI usable', async ({ page }) => {
        const errors = trackErrors(page);
        await installRoutes(page);
        await installXRMock(page, { vr: true, ar: true, rejectWith: 'NotAllowedError' });
        await openFixture(page);

        await page.getByTestId('btn-vr').click();
        await expect(page.getByTestId('xr-error')).toBeVisible();
        await expect(page.getByTestId('xr-error')).toContainText('无法进入 VR');
        await expect(page.getByTestId('xr-error')).toContainText('NotAllowedError');
        await expect(page.getByTestId('btn-vr')).toBeEnabled();
        await expect(page.getByTestId('btn-ar')).toBeEnabled();
        expect(await page.evaluate(() => document.body.dataset.xr)).toBe('none');
        expect((await viewerState(page)).inXR).toBe(false);

        // can try AR next; error text is replaced, not stuck
        await page.getByTestId('btn-ar').click();
        await expect(page.getByTestId('xr-error')).toContainText('无法进入 AR');

        // orbit still works
        const c = center(page);
        const before = await viewerState(page);
        await page.mouse.move(c.x, c.y);
        await page.mouse.down();
        await page.mouse.move(c.x + 90, c.y, { steps: 5 });
        await page.mouse.up();
        await expect.poll(async () => dist((await viewerState(page)).camera, before.camera)).toBeGreaterThan(0.05);

        // rejections are handled and surfaced in the UI (console.warn); they must not escape as page errors
        expect(pageErrorsOf(errors)).toEqual([]);
    });
});
