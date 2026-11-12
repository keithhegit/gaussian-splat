import { expect, test } from '@playwright/test';
import { computeProfile } from '../../src/mobile/device';
import { formatFromPath, parseParams } from '../../src/mobile/params';
import {
    NO_XR_MESSAGE,
    detectXRSupport,
    hasAnyImmersive,
    type XRImmersiveMode,
    type XRSystemLike,
} from '../../src/mobile/xrSupport';

const fakeXR = (impl: (mode: XRImmersiveMode) => Promise<boolean>): XRSystemLike => ({
    isSessionSupported: impl,
});

test.describe('detectXRSupport', () => {
    test('no navigator.xr (iOS Safari): nothing supported', async () => {
        for (const xr of [undefined, null, {} as unknown as XRSystemLike]) {
            const s = await detectXRSupport(xr);
            expect(s).toEqual({ hasXR: false, vr: false, ar: false });
            expect(hasAnyImmersive(s)).toBe(false);
        }
    });

    test('reports vr and ar independently', async () => {
        const vrOnly = await detectXRSupport(fakeXR(async (m) => m === 'immersive-vr'));
        expect(vrOnly).toEqual({ hasXR: true, vr: true, ar: false });
        const arOnly = await detectXRSupport(fakeXR(async (m) => m === 'immersive-ar'));
        expect(arOnly).toEqual({ hasXR: true, vr: false, ar: true });
        const both = await detectXRSupport(fakeXR(async () => true));
        expect(both).toEqual({ hasXR: true, vr: true, ar: true });
        expect(hasAnyImmersive(both)).toBe(true);
    });

    test('a rejecting probe counts as unsupported and does not throw', async () => {
        const s = await detectXRSupport(
            fakeXR(async (m) => {
                if (m === 'immersive-ar') throw new Error('SecurityError');
                return true;
            })
        );
        expect(s).toEqual({ hasXR: true, vr: true, ar: false });
    });

    test('a probe that never settles times out instead of hanging', async () => {
        const s = await detectXRSupport(
            fakeXR((m) => (m === 'immersive-vr' ? new Promise<boolean>(() => undefined) : Promise.resolve(true))),
            50
        );
        expect(s).toEqual({ hasXR: true, vr: false, ar: true });
    });

    test('non-boolean truthy values are not treated as support', async () => {
        const s = await detectXRSupport(fakeXR(async () => 'yes' as unknown as boolean));
        expect(s.vr).toBe(false);
        expect(s.ar).toBe(false);
    });

    test('the unsupported message mentions the documented alternatives', () => {
        expect(NO_XR_MESSAGE).toContain('iOS Safari 不支持沉浸式 WebXR');
        expect(NO_XR_MESSAGE).toContain('单指旋转、双指缩放');
        expect(NO_XR_MESSAGE).toContain('Android Chrome（需 ARCore）');
        expect(NO_XR_MESSAGE).toContain('Meta Quest 浏览器');
    });
});

test.describe('parseParams', () => {
    test('empty', () => {
        expect(parseParams('')).toEqual({ kind: 'none' });
        expect(parseParams('?foo=bar')).toEqual({ kind: 'none' });
    });

    test('?scene=<key> resolves a catalog scene', () => {
        const r = parseParams('?scene=planet');
        expect(r.kind).toBe('scene');
        if (r.kind !== 'scene') return;
        expect(r.source.url).toBe('https://glb.keithhe.com/ar/spz/planet.spz');
        expect(r.source.name).toBe('planet.spz');
        expect(r.source.format).toBe('spz');
        expect(r.source.sizeBytes).toBeGreaterThan(28_000_000);
    });

    test('unknown scene key is an error', () => {
        expect(parseParams('?scene=nope')).toMatchObject({ kind: 'error' });
    });

    test('?url= accepts https only', () => {
        const ok = parseParams('?url=' + encodeURIComponent('https://example.com/a/b%20c.ply?x=1'));
        expect(ok.kind).toBe('url');
        if (ok.kind === 'url') {
            expect(ok.source.format).toBe('ply');
            expect(ok.source.name).toBe('b c.ply');
        }
        for (const bad of ['http://example.com/a.ply', 'file:///etc/a.ply', 'javascript:alert(1)', 'data:text/plain,hi', 'not a url']) {
            expect(parseParams('?url=' + encodeURIComponent(bad)), bad).toMatchObject({ kind: 'error' });
        }
    });

    test('?url= without a known extension needs &format=', () => {
        const u = encodeURIComponent('https://example.com/download?id=1');
        expect(parseParams(`?url=${u}`)).toMatchObject({ kind: 'error' });
        const forced = parseParams(`?url=${u}&format=ksplat`);
        expect(forced.kind).toBe('url');
        if (forced.kind === 'url') expect(forced.source.format).toBe('ksplat');
        expect(parseParams(`?url=${u}&format=exe`)).toMatchObject({ kind: 'error' });
    });

    test('?url= wins over ?scene=', () => {
        const r = parseParams('?scene=planet&url=' + encodeURIComponent('https://example.com/x.splat'));
        expect(r.kind).toBe('url');
    });

    test('formatFromPath handles every supported extension (case-insensitive)', () => {
        expect(formatFromPath('/a.PLY')).toBe('ply');
        expect(formatFromPath('/a.splat')).toBe('splat');
        expect(formatFromPath('/a.ksplat')).toBe('ksplat');
        expect(formatFromPath('/a.spz')).toBe('spz');
        expect(formatFromPath('/a.glb')).toBeNull();
    });
});

test.describe('computeProfile (performance defaults)', () => {
    const iphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 15_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/15.0 Mobile/15E148 Safari/604.1';
    const pixel = 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36';
    const desktop = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';

    test('phones: SH 0, no MSAA, DPR capped at 1.5', () => {
        for (const ua of [iphone, pixel]) {
            const p = computeProfile({ userAgent: ua, maxTouchPoints: 5, hardwareConcurrency: 8 }, 390);
            expect(p).toMatchObject({ phone: true, lowEnd: false, shDegree: 0, antialias: false, maxPixelRatio: 1.5 });
        }
    });

    test('low-end phones cap DPR at 1.25', () => {
        expect(computeProfile({ userAgent: pixel, maxTouchPoints: 5, deviceMemory: 2 }, 360).maxPixelRatio).toBe(1.25);
        expect(computeProfile({ userAgent: pixel, maxTouchPoints: 5, hardwareConcurrency: 4 }, 360).maxPixelRatio).toBe(1.25);
    });

    test('desktop: SH 1, MSAA on, DPR capped at 1.5', () => {
        const p = computeProfile({ userAgent: desktop, maxTouchPoints: 0, hardwareConcurrency: 4, deviceMemory: 4 }, 900);
        expect(p).toMatchObject({ phone: false, lowEnd: false, shDegree: 1, antialias: true, maxPixelRatio: 1.5 });
    });
});
