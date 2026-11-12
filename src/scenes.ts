/**
 * Shared scene catalog.
 *
 * This is the single source of truth for both the portal page (index.html,
 * src/XRManager.ts) and the mobile viewer (mobile.html, src/mobile/*).
 *
 * The catalog is hardcoded on purpose: the public R2 bucket has no list API and
 * there is no manifest, bucket binding or Pages Function. See MOBILE.md for how
 * to add a scene. `public/scenes.json` mirrors this file and is kept in sync by
 * `npm run gen:scenes` (verified by the unit tests).
 */

export interface SceneDef {
    /** Stable key; used for `?scene=<key>` and `data-scene` attributes. */
    readonly key: string;
    /** Display title (same strings as the portal carousel). */
    readonly title: string;
    /** Absolute splat URL (.spz / .ply / .ksplat / .splat are all accepted by the viewer). */
    readonly url: string;
    /** Thumbnail URL. Omitted for scenes without one (UIs fall back to a CSS gradient). */
    readonly thumb?: string;
    /** Approximate download size in bytes (from HEAD on R2); used for display only. */
    readonly sizeBytes: number;
}

const SPZ_BASE = 'https://glb.keithhe.com/ar/spz';

const spz = (
    key: string,
    title: string,
    sizeBytes: number,
    opts: { file?: string; withThumb?: boolean } = {}
): SceneDef => {
    const file = opts.file ?? key;
    const withThumb = opts.withThumb ?? true;
    return {
        key,
        title,
        url: `${SPZ_BASE}/${file}.spz`,
        ...(withThumb ? { thumb: `${SPZ_BASE}/pic/${key}.png` } : {}),
        sizeBytes,
    };
};

export const SCENES: readonly SceneDef[] = [
    spz('cthulhu_hall', 'Cthulhu Hall', 28848471),
    spz('planet', 'Planet', 30988879),
    spz('color-trees', 'Color Trees', 31181102),
    spz('game-snow', 'Game Snow', 30701543),
    spz('sci-fi-pryamid', 'Sci‑Fi Pryamid', 30349625),
    spz('throne', 'Throne', 28191452),
    spz('wedding', 'Wedding', 29750899),
    spz('xmas_tree', 'Xmas Tree', 29445058),
    // On R2 but has no thumbnail (pic/ancient_town.png is 404).
    spz('ancient_town', 'Ancient Town', 30201551, { withThumb: false }),
];

/** key -> url map (shape of the old private SCENES map in XRManager). */
export const SCENE_URLS: Readonly<Record<string, string>> = Object.fromEntries(
    SCENES.map((s) => [s.key, s.url])
);

export function getScene(key: string): SceneDef | undefined {
    return SCENES.find((s) => s.key === key);
}

/** "28.8 MB" style label (decimal MB, matches what R2 / browsers report). */
export function formatSize(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes <= 0) return '';
    if (bytes < 1_000_000) return `${Math.max(1, Math.round(bytes / 1000))} KB`;
    const mb = bytes / 1_000_000;
    return mb >= 10 ? `${mb.toFixed(0)} MB` : `${mb.toFixed(1)} MB`;
}
