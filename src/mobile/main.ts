import './mobile.css';
import { SCENES, formatSize, type SceneDef } from '../scenes';
import { detectProfile } from './device';
import { HttpError } from './download';
import { parseParams, sourceFromScene, type SplatSource } from './params';
import { LoadCancelledError, SplatViewer, type LoadProgress } from './splatViewer';
import {
    NO_XR_MESSAGE,
    detectXRSupport,
    hasAnyImmersive,
    type XRImmersiveMode,
    type XRSupport,
} from './xrSupport';

type ScreenState = 'list' | 'loading' | 'ready' | 'error';

function el<T extends HTMLElement>(id: string): T {
    const node = document.getElementById(id);
    if (!node) throw new Error(`Missing #${id}`);
    return node as T;
}

const listScreen = el<HTMLElement>('list-screen');
const sceneList = el<HTMLUListElement>('scene-list');
const listError = el<HTMLElement>('list-error');
const viewerScreen = el<HTMLElement>('viewer-screen');
const viewerHost = el<HTMLElement>('viewer-host');
const hud = el<HTMLElement>('hud');
const hudTitle = el<HTMLElement>('hud-title');
const loadingPanel = el<HTMLElement>('loading-panel');
const loadingTitle = el<HTMLElement>('loading-title');
const loadingFile = el<HTMLElement>('loading-file');
const loadingSize = el<HTMLElement>('loading-size');
const loadingDetail = el<HTMLElement>('loading-detail');
const progress = el<HTMLElement>('progress');
const progressFill = el<HTMLElement>('progress-fill');
const errorPanel = el<HTMLElement>('error-panel');
const errorFile = el<HTMLElement>('error-file');
const errorMessage = el<HTMLElement>('error-message');
const xrBar = el<HTMLElement>('xr-bar');
const btnVR = el<HTMLButtonElement>('btn-vr');
const btnAR = el<HTMLButtonElement>('btn-ar');
const xrNote = el<HTMLElement>('xr-note');
const xrError = el<HTMLElement>('xr-error');
const xrOverlay = el<HTMLElement>('xr-overlay');
const btnXrExit = el<HTMLButtonElement>('btn-xr-exit');

const profile = detectProfile();

let viewer: SplatViewer | null = null;
let current: SplatSource | null = null;
let xrSupportPromise: Promise<XRSupport> | null = null;
let openSeq = 0;

function setState(state: ScreenState) {
    document.body.dataset.state = state;
    listScreen.hidden = state !== 'list';
    viewerScreen.hidden = state === 'list';
    loadingPanel.hidden = state !== 'loading';
    errorPanel.hidden = state !== 'error';
    hud.hidden = state !== 'ready';
}

// ------------------------------------------------------------------ catalog

function sceneCard(scene: SceneDef): HTMLLIElement {
    const li = document.createElement('li');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'scene-card';
    btn.dataset.scene = scene.key;
    btn.setAttribute('data-testid', 'scene-card');
    btn.setAttribute('aria-label', `${scene.title}，约 ${formatSize(scene.sizeBytes)}`);
    // Stable pseudo-random hue per key for the no-thumbnail fallback.
    let hue = 0;
    for (const ch of scene.key) hue = (hue * 31 + ch.charCodeAt(0)) % 360;
    btn.style.setProperty('--hue', String(hue));

    if (scene.thumb) {
        const img = document.createElement('img');
        img.className = 'scene-card__img';
        img.alt = '';
        img.loading = 'lazy';
        img.decoding = 'async';
        img.src = scene.thumb;
        img.addEventListener('error', () => img.remove()); // CSS gradient fallback shows through
        btn.appendChild(img);
    }

    const body = document.createElement('div');
    body.className = 'scene-card__body';
    const title = document.createElement('div');
    title.className = 'scene-card__title';
    title.textContent = scene.title;
    const meta = document.createElement('div');
    meta.className = 'scene-card__meta';
    meta.textContent = `约 ${formatSize(scene.sizeBytes)}`;
    body.append(title, meta);
    btn.appendChild(body);

    btn.addEventListener('click', () => {
        void openSource(sourceFromScene(scene), { push: true });
    });

    li.appendChild(btn);
    return li;
}

function renderCatalog() {
    sceneList.replaceChildren(...SCENES.map(sceneCard));
}

// ------------------------------------------------------------------- viewer

function ensureViewer(): SplatViewer {
    if (viewer) return viewer;
    const v = new SplatViewer(viewerHost, profile, {
        onXRChange: handleXRChange,
        onRuntimeError: (message) => showError(message),
    });
    v.setOverlayRoot(xrOverlay);
    viewer = v;
    return v;
}

// Debug/test hook (same idea as the portal's window.__portalDebug).
declare global {
    interface Window {
        __mobileDebug?: {
            profile: typeof profile;
            state: () => ReturnType<SplatViewer['debugState']> | null;
        };
    }
}
window.__mobileDebug = { profile, state: () => viewer?.debugState() ?? null };

function showProgress(source: SplatSource, p: LoadProgress | null) {
    loadingFile.textContent = source.name;
    const size = source.sizeBytes ? `约 ${formatSize(source.sizeBytes)}` : '';
    loadingSize.textContent = size;
    if (!p) {
        progress.classList.remove('is-indeterminate');
        progressFill.style.width = '0%';
        progress.setAttribute('aria-valuenow', '0');
        loadingTitle.textContent = '正在加载…';
        loadingDetail.textContent = size ? `连接中… ${size}` : '连接中…';
        return;
    }
    if (p.phase === 'download') {
        loadingTitle.textContent = '正在下载…';
        if (p.percent === null) {
            // Total size unknown (no readable Content-Length and no catalog hint): show activity + bytes only.
            progress.classList.add('is-indeterminate');
            progress.removeAttribute('aria-valuenow');
            loadingDetail.textContent = `已下载 ${formatSize(p.loaded) || '0 KB'}`;
            return;
        }
        const pct = Math.round(p.percent);
        progress.classList.remove('is-indeterminate');
        progressFill.style.width = `${pct}%`;
        progress.setAttribute('aria-valuenow', String(pct));
        const bytes = `${formatSize(p.loaded) || '0 KB'}${p.total ? ` / ${formatSize(p.total)}` : ''}`;
        loadingDetail.textContent = `${pct}% · ${bytes}`;
    } else {
        // Decoding / building the splat mesh has no meaningful percentage.
        progress.classList.add('is-indeterminate');
        progress.removeAttribute('aria-valuenow');
        loadingTitle.textContent = '正在解析…';
        loadingDetail.textContent = '解码并构建点云，请稍候';
    }
}

function showError(message: string) {
    setState('error');
    errorFile.textContent = current?.name ?? '';
    errorMessage.textContent = message;
}

function describeError(err: unknown): string {
    if (err instanceof HttpError) return `下载失败：服务器返回 ${err.message}（文件不存在或无权访问）。`;
    const raw = err instanceof Error ? err.message : String(err);
    if (err instanceof TypeError || /Failed to fetch|NetworkError|Load failed/i.test(raw)) {
        return `无法下载文件（网络错误、被拦截或服务器不可达）。\n${raw}`;
    }
    return raw || '未知错误';
}

async function openSource(source: SplatSource, opts: { push?: boolean } = {}) {
    const seq = ++openSeq;
    current = source;
    hudTitle.textContent = source.name;
    xrError.hidden = true;
    xrError.textContent = '';
    setState('loading');
    showProgress(source, null);

    if (opts.push && source.sceneKey) {
        const url = new URL(window.location.href);
        url.search = `?scene=${encodeURIComponent(source.sceneKey)}`;
        history.pushState({ viewer: true }, '', url);
    }

    const v = ensureViewer();
    try {
        await v.load(source, (p) => {
            if (seq === openSeq) showProgress(source, p);
        });
    } catch (err) {
        if (err instanceof LoadCancelledError || seq !== openSeq) return;
        console.warn('[mobile] load failed:', err);
        showError(describeError(err));
        return;
    }
    if (seq !== openSeq) return;

    setState('ready');
    void refreshXR();
}

/** Return to the catalog, cancelling/disposing whatever is loading or loaded. */
function showList() {
    openSeq++;
    current = null;
    void viewer?.exitXR();
    void viewer?.unload();
    setState('list');
}

function goBack() {
    if (history.state && (history.state as { viewer?: boolean }).viewer) {
        history.back(); // popstate handler calls showList()
    } else {
        showList();
        const url = new URL(window.location.href);
        if (url.search) {
            url.search = '';
            history.replaceState(null, '', url);
        }
    }
}

// ----------------------------------------------------------------------- XR

async function refreshXR() {
    xrSupportPromise ??= detectXRSupport(navigator.xr);
    const support = await xrSupportPromise;
    // The user may have left the viewer while probing.
    if (document.body.dataset.state !== 'ready') return;

    btnVR.hidden = !support.vr;
    btnAR.hidden = !support.ar;
    const any = hasAnyImmersive(support);
    xrBar.hidden = !any;
    xrNote.hidden = any;
    if (!any) xrNote.textContent = NO_XR_MESSAGE;
}

async function startXR(mode: XRImmersiveMode) {
    if (!viewer) return;
    xrError.hidden = true;
    xrError.textContent = '';
    btnVR.disabled = true;
    btnAR.disabled = true;
    try {
        // Must stay the first thing in the click handler: requestSession needs the user gesture.
        await viewer.enterXR(mode);
    } catch (err) {
        const msg = err instanceof Error ? `${err.name !== 'Error' ? `${err.name}: ` : ''}${err.message}` : String(err);
        console.warn('[mobile] enterXR failed:', err);
        xrError.textContent = `无法进入${mode === 'immersive-vr' ? ' VR' : ' AR'}：${msg}`;
        xrError.hidden = false;
    } finally {
        btnVR.disabled = false;
        btnAR.disabled = false;
    }
}

function handleXRChange(active: boolean, mode: XRImmersiveMode | null) {
    document.body.dataset.xr = active && mode ? mode : 'none';
    btnXrExit.hidden = !active;
    hud.style.visibility = active ? 'hidden' : '';
}

// ----------------------------------------------------------------- wiring

el<HTMLButtonElement>('btn-back').addEventListener('click', goBack);
el<HTMLButtonElement>('btn-cancel').addEventListener('click', goBack);
el<HTMLButtonElement>('btn-error-back').addEventListener('click', goBack);
el<HTMLButtonElement>('btn-retry').addEventListener('click', () => {
    if (current) void openSource(current);
});
el<HTMLButtonElement>('btn-flip').addEventListener('click', () => viewer?.flip());
el<HTMLButtonElement>('btn-reset').addEventListener('click', () => viewer?.resetView());
btnVR.addEventListener('click', () => void startXR('immersive-vr'));
btnAR.addEventListener('click', () => void startXR('immersive-ar'));
btnXrExit.addEventListener('click', () => void viewer?.exitXR());
// Taps on the overlay button must not be treated as XR "select" (tap-to-place) events.
xrOverlay.addEventListener('beforexrselect', (e) => e.preventDefault());

window.addEventListener('popstate', () => {
    if (document.body.dataset.state !== 'list') showList();
});

renderCatalog();
setState('list');

const parsed = parseParams(window.location.search);
if (parsed.kind === 'error') {
    listError.textContent = parsed.message;
    listError.hidden = false;
} else if (parsed.kind === 'scene' || parsed.kind === 'url') {
    void openSource(parsed.source);
}
