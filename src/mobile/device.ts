/** Device profile used to pick performance-conscious defaults. */

export interface DeviceProfile {
    /** Phone / small touch device. */
    phone: boolean;
    /** Heuristically low-end (little RAM or few cores). */
    lowEnd: boolean;
    /** Max renderer pixel ratio. */
    maxPixelRatio: number;
    /** Gaussian-splats-3d `sphericalHarmonicsDegree`. */
    shDegree: 0 | 1;
    /** Whether to request an antialiased WebGL context. */
    antialias: boolean;
}

interface NavigatorHints {
    userAgent?: string;
    maxTouchPoints?: number;
    deviceMemory?: number;
    hardwareConcurrency?: number;
}

export function computeProfile(nav: NavigatorHints, viewportShortSide: number): DeviceProfile {
    const ua = nav.userAgent ?? '';
    const uaPhone = /iPhone|iPod|Android.+Mobile|Mobile/i.test(ua);
    const touch = (nav.maxTouchPoints ?? 0) > 0;
    // Narrow touch devices (e.g. emulated phones, small tablets in portrait) count as phones too.
    const phone = uaPhone || (touch && viewportShortSide <= 480);

    const lowMemory = typeof nav.deviceMemory === 'number' && nav.deviceMemory <= 4;
    const fewCores = typeof nav.hardwareConcurrency === 'number' && nav.hardwareConcurrency <= 4;
    const lowEnd = phone && (lowMemory || fewCores);

    return {
        phone,
        lowEnd,
        maxPixelRatio: lowEnd ? 1.25 : 1.5,
        shDegree: phone ? 0 : 1,
        antialias: !phone,
    };
}

export function detectProfile(): DeviceProfile {
    const nav = navigator as Navigator & { deviceMemory?: number };
    return computeProfile(
        {
            userAgent: nav.userAgent,
            maxTouchPoints: nav.maxTouchPoints,
            deviceMemory: nav.deviceMemory,
            hardwareConcurrency: nav.hardwareConcurrency,
        },
        Math.min(window.innerWidth, window.innerHeight)
    );
}
