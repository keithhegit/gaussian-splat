/**
 * Query-string handling for the mobile viewer. Pure functions, unit-tested.
 *
 *   ?scene=<key>                 auto-load a catalog scene
 *   ?url=<absolute-https-url>    load a custom splat (https only)
 *   ?format=ply|splat|ksplat|spz force the format when the URL has no usable extension
 */
import { getScene, type SceneDef } from '../scenes';

export type SplatFormatName = 'splat' | 'ksplat' | 'ply' | 'spz';

export interface SplatSource {
    /** Human readable file name (shown while loading). */
    name: string;
    url: string;
    format: SplatFormatName;
    /** Approximate size in bytes, when known (catalog scenes). */
    sizeBytes?: number;
    /** Catalog key when the source comes from the catalog. */
    sceneKey?: string;
}

export type ParsedParams =
    | { kind: 'none' }
    | { kind: 'scene'; source: SplatSource }
    | { kind: 'url'; source: SplatSource }
    | { kind: 'error'; message: string };

const FORMATS: readonly SplatFormatName[] = ['splat', 'ksplat', 'ply', 'spz'];

export function formatFromPath(pathname: string): SplatFormatName | null {
    const lower = pathname.toLowerCase();
    for (const f of FORMATS) {
        if (lower.endsWith(`.${f}`)) return f;
    }
    return null;
}

export function sourceFromScene(scene: SceneDef): SplatSource {
    const fileName = decodeURIComponent(new URL(scene.url).pathname.split('/').pop() ?? scene.key);
    return {
        name: fileName,
        url: scene.url,
        format: formatFromPath(new URL(scene.url).pathname) ?? 'spz',
        sizeBytes: scene.sizeBytes,
        sceneKey: scene.key,
    };
}

export function parseParams(search: string): ParsedParams {
    const params = new URLSearchParams(search);
    const sceneKey = params.get('scene');
    const rawUrl = params.get('url');

    if (rawUrl) {
        let parsed: URL;
        try {
            parsed = new URL(rawUrl);
        } catch {
            return { kind: 'error', message: `无效的 url 参数：${rawUrl}` };
        }
        if (parsed.protocol !== 'https:') {
            return { kind: 'error', message: '仅支持 https 链接（?url= 必须以 https:// 开头）。' };
        }
        const forced = params.get('format')?.toLowerCase() as SplatFormatName | undefined;
        const format = forced && FORMATS.includes(forced) ? forced : formatFromPath(parsed.pathname);
        if (!format) {
            return {
                kind: 'error',
                message: '无法识别文件格式。请使用 .spz / .ply / .ksplat / .splat 链接，或添加 &format=ply 等参数。',
            };
        }
        const name = decodeURIComponent(parsed.pathname.split('/').pop() || parsed.hostname);
        return { kind: 'url', source: { name, url: parsed.toString(), format } };
    }

    if (sceneKey) {
        const scene = getScene(sceneKey);
        if (!scene) return { kind: 'error', message: `未找到场景：${sceneKey}` };
        return { kind: 'scene', source: sourceFromScene(scene) };
    }

    return { kind: 'none' };
}
