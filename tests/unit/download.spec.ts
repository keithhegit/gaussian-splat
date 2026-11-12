import { expect, test } from '@playwright/test';
import { HttpError, computeProgress, downloadWithProgress, type DownloadProgress } from '../../src/mobile/download';

/** A fetch() stand-in that streams `chunks` and lets us choose which headers are visible. */
function fakeFetch(opts: { chunks: number[]; headers?: Record<string, string>; status?: number; statusText?: string }): typeof fetch {
    return (async (_url: string, init?: RequestInit) => {
        const status = opts.status ?? 200;
        let i = 0;
        const stream = new ReadableStream<Uint8Array>({
            pull(controller) {
                if (init?.signal?.aborted) {
                    controller.error(new DOMException('aborted', 'AbortError'));
                    return;
                }
                if (i >= opts.chunks.length) {
                    controller.close();
                    return;
                }
                controller.enqueue(new Uint8Array(opts.chunks[i++]));
            },
        });
        return new Response(status >= 200 && status < 300 ? stream : 'nope', {
            status,
            statusText: opts.statusText ?? '',
            headers: opts.headers,
        });
    }) as unknown as typeof fetch;
}

test.describe('downloadWithProgress', () => {
    test('uses Content-Length when readable and finishes at exactly 100%', async () => {
        const seen: DownloadProgress[] = [];
        const blob = await downloadWithProgress('https://x/y.spz', {
            fetchImpl: fakeFetch({ chunks: [250, 250, 500], headers: { 'content-length': '1000' } }),
            onProgress: (p) => seen.push(p),
            sizeHint: 5_000, // ignored: header wins
        });
        expect(blob.size).toBe(1000);
        expect(seen.map((p) => Math.round(p.percent ?? -1))).toEqual([0, 25, 50, 99, 100]);
        expect(seen.at(-1)).toEqual({ loaded: 1000, total: 1000, percent: 100 });
    });

    test('falls back to the size hint when Content-Length is hidden (cross-origin R2)', async () => {
        const seen: DownloadProgress[] = [];
        const blob = await downloadWithProgress('https://x/y.spz', {
            fetchImpl: fakeFetch({ chunks: [400, 400, 400] }), // no content-length header
            onProgress: (p) => seen.push(p),
            sizeHint: 1000,
        });
        expect(blob.size).toBe(1200);
        // loaded may exceed the estimate: never above 99% until the stream ends
        expect(Math.max(...seen.slice(0, -1).map((p) => p.percent ?? 0))).toBeLessThanOrEqual(99);
        expect(seen.at(-1)?.percent).toBe(100);
        expect(seen[1]).toMatchObject({ loaded: 400, total: 1000 });
    });

    test('no total at all -> percent is null (indeterminate) but bytes are still reported', async () => {
        const seen: DownloadProgress[] = [];
        await downloadWithProgress('https://x/y.ply', { fetchImpl: fakeFetch({ chunks: [10, 20] }), onProgress: (p) => seen.push(p) });
        expect(seen.slice(0, -1).every((p) => p.percent === null)).toBe(true);
        expect(seen[2]).toMatchObject({ loaded: 30, total: null, percent: null });
        expect(seen.at(-1)).toMatchObject({ loaded: 30, percent: 100 });
    });

    test('HTTP errors reject with HttpError carrying the status', async () => {
        const err = await downloadWithProgress('https://x/missing.spz', {
            fetchImpl: fakeFetch({ chunks: [], status: 404, statusText: 'Not Found' }),
        }).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(HttpError);
        expect((err as HttpError).status).toBe(404);
        expect((err as HttpError).message).toBe('HTTP 404 Not Found');
    });

    test('abort rejects with AbortError', async () => {
        const ctl = new AbortController();
        const p = downloadWithProgress('https://x/y.spz', {
            fetchImpl: fakeFetch({ chunks: [1, 1, 1, 1] }),
            signal: ctl.signal,
            onProgress: (pr) => {
                if (pr.loaded >= 2) ctl.abort();
            },
        });
        const err = await p.catch((e: unknown) => e);
        expect((err as DOMException).name).toBe('AbortError');
    });

    test('computeProgress clamps to 99 and handles missing totals', () => {
        expect(computeProgress(50, 100).percent).toBe(50);
        expect(computeProgress(500, 100).percent).toBe(99);
        expect(computeProgress(5, null)).toEqual({ loaded: 5, total: null, percent: null });
        expect(computeProgress(5, 0)).toEqual({ loaded: 5, total: null, percent: null });
    });
});
