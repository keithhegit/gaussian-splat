/**
 * WebXR capability detection for the mobile viewer.
 *
 * Kept free of DOM/three imports so it can be unit-tested in plain Node.
 */

export type XRImmersiveMode = 'immersive-vr' | 'immersive-ar';

/** The minimal slice of `navigator.xr` we rely on. */
export interface XRSystemLike {
    isSessionSupported(mode: XRImmersiveMode): Promise<boolean>;
}

export interface XRSupport {
    /** `navigator.xr` exists at all. */
    hasXR: boolean;
    vr: boolean;
    ar: boolean;
}

export const NO_XR_SUPPORT: XRSupport = { hasXR: false, vr: false, ar: false };

/** Shown when neither immersive-vr nor immersive-ar is available (typical on iOS Safari). */
export const NO_XR_MESSAGE =
    'iOS Safari 不支持沉浸式 WebXR，可用单指旋转、双指缩放在 3D 中查看；' +
    '如需 AR 请用 Android Chrome（需 ARCore）或 Meta Quest 浏览器 / 支持 WebXR 的眼镜。';

/**
 * Resolve a single support probe to a boolean. Never throws and never hangs:
 * some runtimes reject, others never settle.
 */
async function probe(xr: XRSystemLike, mode: XRImmersiveMode, timeoutMs: number): Promise<boolean> {
    try {
        const result = await new Promise<boolean>((resolve, reject) => {
            const timer = setTimeout(() => resolve(false), timeoutMs);
            Promise.resolve(xr.isSessionSupported(mode)).then(
                (v) => {
                    clearTimeout(timer);
                    resolve(v === true);
                },
                (e: unknown) => {
                    clearTimeout(timer);
                    reject(e);
                }
            );
        });
        return result;
    } catch {
        return false;
    }
}

/** Probe `immersive-vr` and `immersive-ar` support in parallel. */
export async function detectXRSupport(
    xr: XRSystemLike | null | undefined,
    timeoutMs = 3000
): Promise<XRSupport> {
    if (!xr || typeof xr.isSessionSupported !== 'function') return { ...NO_XR_SUPPORT };
    const [vr, ar] = await Promise.all([
        probe(xr, 'immersive-vr', timeoutMs),
        probe(xr, 'immersive-ar', timeoutMs),
    ]);
    return { hasXR: true, vr, ar };
}

export function hasAnyImmersive(s: XRSupport): boolean {
    return s.vr || s.ar;
}