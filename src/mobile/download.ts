/**
 * Streaming download with byte-level progress.
 *
 * Why not rely on gaussian-splats-3d's own progress callback? It derives the percentage from the
 * `Content-Length` response header, which is hidden from cross-origin pages unless the server sends
 * `Access-Control-Expose-Headers: Content-Length` (the public R2 bucket does not), so it would sit at
 * 0% until the very end. Here we fall back to a size hint (the catalog's approximate size).
 *
 * Pure (no DOM globals besides the injected `fetchImpl`), so it is unit-tested in Node.
 */

export interface DownloadProgress {
    loaded: number;
    /** Best known total in bytes (Content-Length, else the hint), or null if unknown. */
    total: number | null;
    /** 0..100, or null when no total is known. Stays below 100 until the download completes. */
    percent: number | null;
}

export interface DownloadOptions {
    signal?: AbortSignal;
    /** Approximate size in bytes, used when Content-Length is unreadable. */
    sizeHint?: number;
    onProgress?: (p: DownloadProgress) => void;
    fetchImpl?: typeof fetch;
}

export class HttpError extends Error {
    constructor(public readonly status: number, statusText: string) {
        super(`HTTP ${status}${statusText ? ` ${statusText}` : ''}`);
        this.name = 'HttpError';
    }
}

export function computeProgress(loaded: number, total: number | null): DownloadProgress {
    if (total === null || total <= 0) return { loaded, total: null, percent: null };
    // Never report 100% until the stream actually ends (the total may be only an estimate).
    const percent = Math.min(99, (loaded / total) * 100);
    return { loaded, total, percent };
}

export async function downloadWithProgress(url: string, opts: DownloadOptions = {}): Promise<Blob> {
    const doFetch = opts.fetchImpl ?? fetch;
    const res = await doFetch(url, { signal: opts.signal });
    if (!res.ok) throw new HttpError(res.status, res.statusText);

    const header = res.headers.get('Content-Length');
    const headerTotal = header ? Number.parseInt(header, 10) : NaN;
    const total = Number.isFinite(headerTotal) && headerTotal > 0 ? headerTotal : (opts.sizeHint ?? null);

    opts.onProgress?.(computeProgress(0, total));

    if (!res.body) {
        // No streaming support: fall back to a single read.
        const blob = await res.blob();
        opts.onProgress?.({ loaded: blob.size, total: blob.size, percent: 100 });
        return blob;
    }

    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let loaded = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
            chunks.push(value);
            loaded += value.byteLength;
            opts.onProgress?.(computeProgress(loaded, total));
        }
    }
    opts.onProgress?.({ loaded, total: loaded, percent: 100 });
    return new Blob(chunks as BlobPart[]);
}
