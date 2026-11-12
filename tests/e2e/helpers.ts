import type { CDPSession, Page, TestInfo } from '@playwright/test';
import { readFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const fixturePath = (name: string) => fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url));
export const FIXTURE_PLY = readFileSync(fixturePath('tiny.ply'));
export const FIXTURE_SPZ = readFileSync(fixturePath('tiny.spz'));

/** Fake https origin for `?url=` tests (never leaves the machine: intercepted by page.route). */
export const FIXTURE_PLY_URL = 'https://fixtures.test/tiny.ply';

const ONE_PX_PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64'
);

const CORS = { 'access-control-allow-origin': '*' };

/**
 * Route interception shared by all e2e tests. Nothing real is downloaded:
 *  - thumbnails -> 1x1 PNG
 *  - fixtures.test/tiny.ply -> tests/fixtures/tiny.ply (optionally delayed to observe loading UI)
 *  - every catalog .spz on R2 -> 404 unless a test overrides it (guards against 30 MB downloads)
 */
export async function installRoutes(page: Page, opts: { fixtureDelayMs?: number } = {}) {
    await page.route('https://glb.keithhe.com/**', (route) => {
        const url = route.request().url();
        if (url.includes('/pic/')) {
            return route.fulfill({ status: 200, contentType: 'image/png', headers: CORS, body: ONE_PX_PNG });
        }
        return route.fulfill({ status: 404, contentType: 'text/plain', headers: CORS, body: 'not found (blocked in tests)' });
    });
    await page.route('https://pub-c98d5902eedf42f6a9765dfad981fd88.r2.dev/**', (route) =>
        route.fulfill({ status: 200, contentType: 'image/png', headers: CORS, body: ONE_PX_PNG })
    );
    await page.route(FIXTURE_PLY_URL, async (route) => {
        if (opts.fixtureDelayMs) await new Promise((r) => setTimeout(r, opts.fixtureDelayMs));
        await route.fulfill({
            status: 200,
            contentType: 'application/octet-stream',
            headers: CORS,
            body: FIXTURE_PLY,
        });
    });
}

/** Serve tiny.spz in place of a real catalog scene (real production format, ~3 KB instead of ~30 MB). */
export async function serveTinySpzFor(page: Page, sceneUrl: string, opts: { delayMs?: number } = {}) {
    await page.route(sceneUrl, async (route) => {
        if (opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs));
        await route.fulfill({ status: 200, contentType: 'application/gzip', headers: CORS, body: FIXTURE_SPZ });
    });
}

export interface ErrorLog {
    pageErrors: string[];
    consoleErrors: string[];
    /** Console warnings are collected for the report but never fail a test. */
    consoleWarnings: string[];
}

/**
 * Known benign console noise that is ignored by `expectNoErrors`. Keep this list EMPTY unless a
 * message is understood and documented here (see MOBILE.md / REPORT.md).
 */
export const BENIGN_CONSOLE_ERRORS: RegExp[] = [];

export function trackErrors(page: Page): ErrorLog {
    const log: ErrorLog = { pageErrors: [], consoleErrors: [], consoleWarnings: [] };
    page.on('pageerror', (e) => log.pageErrors.push(`${e.name}: ${e.message}`));
    page.on('console', (m) => {
        if (m.type() === 'error') {
            const text = m.text();
            if (!BENIGN_CONSOLE_ERRORS.some((re) => re.test(text))) log.consoleErrors.push(text);
        } else if (m.type() === 'warning') {
            log.consoleWarnings.push(m.text());
        }
    });
    return log;
}

export function pageErrorsOf(log: ErrorLog): string[] {
    return [...log.pageErrors, ...log.consoleErrors];
}

export interface ViewerState {
    running: boolean;
    hasSplat: boolean;
    inXR: boolean;
    xrMode: string | null;
    xrUsesFloor: boolean;
    hitTest: boolean;
    flipped: boolean;
    pixelRatio: number;
    camera: number[];
    target: number[];
    distance: number;
    splatPosition: number[] | null;
    splatScale: number | null;
    splatCount: number;
}

export async function viewerState(page: Page): Promise<ViewerState> {
    const s = await page.evaluate(() => (window as unknown as { __mobileDebug?: { state(): unknown } }).__mobileDebug?.state() ?? null);
    if (!s) throw new Error('viewer not created yet');
    return s as ViewerState;
}

export async function waitForReady(page: Page) {
    await page.waitForFunction(() => document.body.dataset.state === 'ready', undefined, { timeout: 30_000 });
}

export function screenshotPath(testInfo: TestInfo, name: string): string {
    mkdirSync(fileURLToPath(new URL('../screenshots', import.meta.url)), { recursive: true });
    return fileURLToPath(new URL(`../screenshots/${testInfo.project.name}-${name}.png`, import.meta.url));
}

// ------------------------------------------------------------------ touch

export interface Pt {
    x: number;
    y: number;
}

/** Real multi-touch via CDP (Playwright's touchscreen only supports taps). Chromium only. */
export class Touch {
    private constructor(private readonly cdp: CDPSession) {}

    static async create(page: Page): Promise<Touch> {
        return new Touch(await page.context().newCDPSession(page));
    }

    private send(type: 'touchStart' | 'touchMove' | 'touchEnd', points: Pt[]) {
        return this.cdp.send('Input.dispatchTouchEvent', {
            type,
            touchPoints: type === 'touchEnd' ? [] : points.map((p, id) => ({ x: p.x, y: p.y, id })),
        });
    }

    /** One finger drag from `from` to `to`. */
    async drag(from: Pt, to: Pt, steps = 10) {
        await this.send('touchStart', [from]);
        for (let i = 1; i <= steps; i++) {
            await this.send('touchMove', [{ x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps }]);
        }
        await this.send('touchEnd', []);
    }

    /** Two finger gesture; each finger interpolates from its start to its end point. */
    async twoFinger(a: [Pt, Pt], b: [Pt, Pt], steps = 12) {
        await this.send('touchStart', [a[0], b[0]]);
        for (let i = 1; i <= steps; i++) {
            const t = i / steps;
            const lerp = (p: Pt, q: Pt): Pt => ({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t });
            await this.send('touchMove', [lerp(a[0], a[1]), lerp(b[0], b[1])]);
        }
        await this.send('touchEnd', []);
    }
}

// ----------------------------------------------------------------- WebXR mock

export interface XRMockOptions {
    vr: boolean;
    ar: boolean;
    /** If set, requestSession rejects with this DOMException name. */
    rejectWith?: string;
    /** `false` => requestReferenceSpace('local-floor') rejects (exercises the `local` fallback). */
    localFloor?: boolean;
    /** Provide requestHitTestSource + hit results (AR). */
    hitTest?: boolean;
    /** `false` => remove navigator.xr entirely (iOS Safari). */
    present?: boolean;
}

/**
 * Install a fake `navigator.xr` before the page scripts run.
 *
 * The fake session is just complete enough for three.js' WebXRManager (stub XRWebGLLayer, a frame loop
 * that yields frames without a viewer pose, 'end' event). It validates OUR code paths (capability
 * probing, user-gesture requestSession, reference-space fallback, placement, hit-test, session end,
 * error handling) — not real device rendering.
 */
export async function installXRMock(page: Page, opts: XRMockOptions) {
    await page.addInitScript((o: XRMockOptions) => {
        type W = Window & { __xr?: unknown; XRWebGLLayer?: unknown };
        const w = window as unknown as W;
        const calls: Array<{ mode: string; init: unknown }> = [];
        const state = { calls, sessions: 0, ended: 0, refSpaces: [] as string[], active: null as null | { end(): Promise<void> } };
        w.__xr = state;

        if (o.present === false) {
            // iOS Safari has no `navigator.xr` property at all ('xr' in navigator === false).
            delete (Navigator.prototype as unknown as Record<string, unknown>).xr;
            delete (navigator as unknown as Record<string, unknown>).xr;
            return;
        }

        // Headless Chromium has no XR runtime: makeXRCompatible() would reject (InvalidStateError),
        // which three.js awaits in setSession(). Make it a no-op so the fake session can proceed.
        for (const Ctx of [WebGLRenderingContext, WebGL2RenderingContext]) {
            (Ctx.prototype as unknown as { makeXRCompatible: () => Promise<void> }).makeXRCompatible = async () => {};
        }

        class FakeLayer {
            framebuffer = null;
            framebufferWidth: number;
            framebufferHeight: number;
            constructor(_session: unknown, gl: WebGL2RenderingContext) {
                this.framebufferWidth = gl.drawingBufferWidth;
                this.framebufferHeight = gl.drawingBufferHeight;
            }
            getViewport() {
                return { x: 0, y: 0, width: this.framebufferWidth, height: this.framebufferHeight };
            }
        }
        w.XRWebGLLayer = FakeLayer;

        const makeSession = () => {
            const target = new EventTarget();
            let ended = false;
            const frame: Record<string, unknown> = { getViewerPose: () => null };
            if (o.hitTest) {
                frame.getHitTestResults = () => [
                    { getPose: () => ({ transform: { position: { x: 0.25, y: -0.4, z: -1.1 } } }) },
                ];
            }
            const session: Record<string, unknown> = {
                addEventListener: (...a: [string, EventListener]) => target.addEventListener(...a),
                removeEventListener: (...a: [string, EventListener]) => target.removeEventListener(...a),
                dispatchEvent: (e: Event) => target.dispatchEvent(e),
                renderState: {},
                inputSources: [],
                updateRenderState(s: object) {
                    Object.assign(this.renderState as object, s);
                },
                requestReferenceSpace: async (type: string) => {
                    state.refSpaces.push(type);
                    if (type === 'local-floor' && o.localFloor === false) {
                        throw new DOMException('local-floor reference space is not supported', 'NotSupportedError');
                    }
                    return { type };
                },
                requestAnimationFrame: (cb: (t: number, f: unknown) => void) => setTimeout(() => cb(performance.now(), frame), 16),
                cancelAnimationFrame: (id: number) => clearTimeout(id),
                end: async () => {
                    if (ended) return;
                    ended = true;
                    state.ended++;
                    state.active = null;
                    target.dispatchEvent(new Event('end'));
                },
            };
            if (o.hitTest) {
                session.requestHitTestSource = async () => ({ cancel() {} });
            }
            return session;
        };

        const xr = {
            isSessionSupported: async (mode: string) => (mode === 'immersive-vr' ? o.vr : mode === 'immersive-ar' ? o.ar : false),
            requestSession: async (mode: string, init: unknown) => {
                calls.push({ mode, init });
                // Must happen inside the user-gesture task: record activation state for the test.
                (state as Record<string, unknown>).lastActivation = navigator.userActivation?.isActive ?? null;
                if (o.rejectWith) throw new DOMException('mock rejection', o.rejectWith);
                state.sessions++;
                const session = makeSession();
                state.active = session as unknown as { end(): Promise<void> };
                return session;
            },
            addEventListener() {},
            removeEventListener() {},
        };
        Object.defineProperty(navigator, 'xr', { value: xr, configurable: true });
    }, opts);
}

export interface XRMockState {
    calls: Array<{ mode: string; init: { optionalFeatures?: string[]; domOverlay?: unknown } }>;
    sessions: number;
    ended: number;
    refSpaces: string[];
    lastActivation: boolean | null;
}

export async function xrMockState(page: Page): Promise<XRMockState> {
    return page.evaluate(() => (window as unknown as { __xr: XRMockState }).__xr);
}
