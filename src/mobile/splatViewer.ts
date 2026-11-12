/**
 * Full-viewport 3D Gaussian splat viewer for phones (touch orbit) with an optional
 * WebXR (immersive-vr / immersive-ar) entry.
 *
 * Unlike the portal page this is a plain orbit viewer: no door, no stencil mask,
 * and hit-test is optional.
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { DropInViewer, SceneFormat } from '@mkkellogg/gaussian-splats-3d';
import type { DeviceProfile } from './device';
import { downloadWithProgress, type DownloadProgress } from './download';
import type { SplatFormatName, SplatSource } from './params';
import type { XRImmersiveMode } from './xrSupport';

export type LoadProgress = ({ phase: 'download' } & DownloadProgress) | { phase: 'process' };

export class LoadCancelledError extends Error {
    constructor() {
        super('Load cancelled');
        this.name = 'LoadCancelledError';
    }
}

/** What we use from SplatMesh beyond the THREE.Mesh surface. */
interface SplatMeshLike extends THREE.Mesh {
    computeBoundingBox?: (applySceneTransforms?: boolean, sceneIndex?: number) => THREE.Box3;
    getSplatCount?: () => number;
}

/** LoaderStatus.Processing from gaussian-splats-3d (the Downloading phase is handled by download.ts). */
const LOADER_PROCESSING = 1;

const FORMAT_TO_ENUM: Record<SplatFormatName, number> = {
    splat: SceneFormat.Splat,
    ksplat: SceneFormat.KSplat,
    ply: SceneFormat.Ply,
    spz: SceneFormat.Spz,
};

/** Parsing 30 MB on a slow phone can take a while; only a silent stall should ever hit this. */
const PROCESSING_TIMEOUT_MS = 180_000;
/** Max time we wait for a viewer to dispose (it waits for pending loads, which may never settle). */
const DISPOSE_TIMEOUT_MS = 2_000;

/** Formats the library can load progressively (`.spz` cannot). */
const PROGRESSIVE_FORMATS: readonly SplatFormatName[] = ['splat', 'ksplat', 'ply'];

/** Target largest dimension (metres) of the splat's bounding box inside XR. */
const XR_TARGET_SIZE: Record<XRImmersiveMode, number> = {
    'immersive-vr': 3.0,
    'immersive-ar': 1.5,
};
/** Distance in front of the viewer's start pose where the splat is placed in XR. */
const XR_FRONT_DISTANCE: Record<XRImmersiveMode, number> = {
    'immersive-vr': 2.0,
    'immersive-ar': 1.5,
};
/** With the `local` reference space the origin is the head; assume a seated eye height. */
const LOCAL_SPACE_EYE_HEIGHT = 1.2;

const BACKGROUND = 0x0b0b10;

export interface SplatViewerEvents {
    onXRChange?: (active: boolean, mode: XRImmersiveMode | null) => void;
    /** Fatal runtime problems after load (e.g. WebGL context loss). */
    onRuntimeError?: (message: string) => void;
}

export class SplatViewer {
    public readonly renderer: THREE.WebGLRenderer;
    public readonly scene = new THREE.Scene();
    public readonly camera: THREE.PerspectiveCamera;
    public readonly controls: OrbitControls;

    private readonly container: HTMLElement;
    private readonly profile: DeviceProfile;
    private readonly events: SplatViewerEvents;

    private dropIn: DropInViewer | null = null;
    private splatMesh: SplatMeshLike | null = null;
    /** Bounding box of the splat in its own (untransformed) space. */
    private localBox: THREE.Box3 | null = null;
    private flipped = false;
    private loadToken = 0;
    private downloadAbort: AbortController | null = null;
    private running = false;
    private disposed = false;

    // XR state
    private xrMode: XRImmersiveMode | null = null;
    private xrBusy = false;
    private xrUsesFloor = true;
    private hitTestSource: XRHitTestSource | null = null;
    private hitPlaced = false;
    private lastHit: THREE.Vector3 | null = null;
    private savedOrbit: { position: THREE.Vector3; target: THREE.Vector3 } | null = null;
    private savedClip = { near: 0.05, far: 1000 };
    private overlayRoot: HTMLElement | null = null;

    private readonly onResize = () => this.resize();
    private readonly onVisibility = () => this.syncLoopWithVisibility();
    private readonly onContextLost = (e: Event) => {
        e.preventDefault();
        this.events.onRuntimeError?.('WebGL 上下文丢失，请刷新页面重试。');
    };
    private resizeObserver: ResizeObserver | null = null;

    constructor(container: HTMLElement, profile: DeviceProfile, events: SplatViewerEvents = {}) {
        this.container = container;
        this.profile = profile;
        this.events = events;

        this.renderer = new THREE.WebGLRenderer({
            antialias: profile.antialias,
            alpha: true,
            powerPreference: 'high-performance',
            stencil: false,
        });
        this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, profile.maxPixelRatio));
        this.renderer.setClearColor(BACKGROUND, 1);
        this.renderer.xr.enabled = true;
        this.renderer.domElement.classList.add('viewer-canvas');
        this.renderer.domElement.addEventListener('webglcontextlost', this.onContextLost);
        container.appendChild(this.renderer.domElement);

        this.scene.background = new THREE.Color(BACKGROUND);

        this.camera = new THREE.PerspectiveCamera(60, 1, 0.05, 1000);
        this.camera.position.set(0, 1, 3);

        this.controls = new OrbitControls(this.camera, this.renderer.domElement);
        this.controls.enableDamping = true;
        this.controls.dampingFactor = 0.1;
        this.controls.screenSpacePanning = true;
        this.controls.enablePan = true;
        this.controls.enableZoom = true;
        // One finger orbits, two fingers pinch-dolly + pan (OrbitControls defaults, stated explicitly).
        this.controls.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };
        this.controls.mouseButtons = {
            LEFT: THREE.MOUSE.ROTATE,
            MIDDLE: THREE.MOUSE.DOLLY,
            RIGHT: THREE.MOUSE.PAN,
        };

        this.renderer.xr.addEventListener('sessionstart', () => this.handleXRStart());
        this.renderer.xr.addEventListener('sessionend', () => this.handleXREnd());

        window.addEventListener('resize', this.onResize);
        window.addEventListener('orientationchange', this.onResize);
        document.addEventListener('visibilitychange', this.onVisibility);
        if (typeof ResizeObserver !== 'undefined') {
            this.resizeObserver = new ResizeObserver(() => this.resize());
            this.resizeObserver.observe(container);
        }

        this.resize();
        this.start();
    }

    // ------------------------------------------------------------------ loop

    private start() {
        if (this.running || this.disposed) return;
        this.running = true;
        this.renderer.setAnimationLoop(this.frame);
    }

    private stop() {
        if (!this.running) return;
        this.running = false;
        this.renderer.setAnimationLoop(null);
    }

    /** Pause rendering/sorting while the tab is hidden (XR sessions manage themselves). */
    private syncLoopWithVisibility() {
        if (this.disposed || this.renderer.xr.isPresenting) return;
        if (document.hidden) this.stop();
        else this.start();
    }

    /** Is the render loop currently running? (exposed for tests) */
    public get isRunning(): boolean {
        return this.running;
    }

    private readonly frame = (_time: number, xrFrame?: XRFrame) => {
        if (this.renderer.xr.isPresenting) {
            if (xrFrame) this.updateHitTest(xrFrame);
        } else {
            this.controls.update();
        }
        this.renderer.render(this.scene, this.camera);
    };

    private resize() {
        if (this.disposed || this.renderer.xr.isPresenting) return;
        const w = Math.max(1, this.container.clientWidth || window.innerWidth);
        const h = Math.max(1, this.container.clientHeight || window.innerHeight);
        this.renderer.setSize(w, h, false);
        this.renderer.domElement.style.width = `${w}px`;
        this.renderer.domElement.style.height = `${h}px`;
        this.camera.aspect = w / h;
        this.camera.updateProjectionMatrix();
    }

    // ----------------------------------------------------------------- loading

    public get hasSplat(): boolean {
        return this.splatMesh !== null;
    }

    private createDropIn(): DropInViewer {
        // Option names verified against @mkkellogg/gaussian-splats-3d 0.4.7 (Viewer constructor).
        const viewer = new DropInViewer({
            sharedMemoryForWorkers: false, // no COOP/COEP headers on Pages
            gpuAcceleratedSort: false, // recommended by the library when shared memory is off
            halfPrecisionCovariancesOnGPU: true,
            sphericalHarmonicsDegree: this.profile.shDegree,
            antialiased: false,
        });
        return viewer;
    }

    /** Dispose the current splat (and abort any in-flight download). Safe to call repeatedly. */
    public async unload(): Promise<void> {
        this.loadToken++;
        this.downloadAbort?.abort();
        this.downloadAbort = null;
        const dropIn = this.dropIn;
        this.dropIn = null;
        this.splatMesh = null;
        this.localBox = null;
        this.flipped = false;
        if (dropIn) {
            this.scene.remove(dropIn);
            await disposeQuietly(dropIn);
        }
    }

    /**
     * `addSplatScene`, but it can never hang or leak a page-level error:
     * gaussian-splats-3d does not always settle (or reject) when the data is corrupt - e.g. a bad .spz
     * makes an internal async function throw on `null.shDegree`, leaving the returned promise pending.
     * While we are the ones building a splat, such an unhandled rejection is attributed to this load,
     * and a (generous) watchdog covers any remaining silent stall.
     */
    private guardedAddSplatScene(dropIn: DropInViewer, url: string, options: Record<string, unknown>): Promise<void> {
        return new Promise<void>((resolve, reject) => {
            let settled = false;
            const finish = (fn: () => void) => {
                if (settled) return;
                settled = true;
                window.removeEventListener('unhandledrejection', onUnhandled);
                clearTimeout(timer);
                fn();
            };
            const onUnhandled = (e: PromiseRejectionEvent) => {
                e.preventDefault();
                const reason: unknown = e.reason;
                const detail = reason instanceof Error ? reason.message : String(reason);
                finish(() => reject(new Error(`文件无法解析（格式损坏或不受支持）。\n${detail}`)));
            };
            const timer = setTimeout(
                () => finish(() => reject(new Error('解析超时：文件过大或设备性能不足。'))),
                PROCESSING_TIMEOUT_MS
            );
            window.addEventListener('unhandledrejection', onUnhandled);
            try {
                dropIn.addSplatScene(url, options).then(
                    () => finish(resolve),
                    (err: unknown) => finish(() => reject(err instanceof Error ? err : new Error(String(err))))
                );
            } catch (err) {
                finish(() => reject(err instanceof Error ? err : new Error(String(err))));
            }
        });
    }

    /**
     * Load a splat. Rejects with `LoadCancelledError` if superseded by another load/unload.
     * Disposes any previously loaded viewer first.
     */
    public async load(source: SplatSource, onProgress?: (p: LoadProgress) => void): Promise<void> {
        await this.unload();
        const token = this.loadToken;
        const stale = () => token !== this.loadToken || this.disposed;

        // 1) Download ourselves for reliable byte progress (see download.ts), then hand the blob to the library.
        const abort = new AbortController();
        this.downloadAbort = abort;
        let blob: Blob;
        try {
            blob = await downloadWithProgress(source.url, {
                signal: abort.signal,
                sizeHint: source.sizeBytes,
                onProgress: (p) => {
                    if (!stale()) onProgress?.({ phase: 'download', ...p });
                },
            });
        } catch (err) {
            if (stale() || abort.signal.aborted || isAbortError(err)) throw new LoadCancelledError();
            throw err;
        } finally {
            if (this.downloadAbort === abort) this.downloadAbort = null;
        }
        if (stale()) throw new LoadCancelledError();
        onProgress?.({ phase: 'process' });

        // 2) Parse + build the splat mesh. `format` is explicit because blob: URLs have no extension.
        const objectUrl = URL.createObjectURL(blob);
        try {
            const wantProgressive = PROGRESSIVE_FORMATS.includes(source.format);
            const attempts: boolean[] = wantProgressive ? [true, false] : [false];
            let lastError: unknown = null;

            for (const progressive of attempts) {
                const dropIn = this.createDropIn();
                this.dropIn = dropIn;
                this.scene.add(dropIn);
                try {
                    const options: Record<string, unknown> = {
                        showLoadingUI: false,
                        format: FORMAT_TO_ENUM[source.format],
                        onProgress: (_percent: number, _label: string, status: number) => {
                            if (!stale() && status === LOADER_PROCESSING) onProgress?.({ phase: 'process' });
                        },
                    };
                    if (progressive) options.progressiveLoad = true;
                    await this.guardedAddSplatScene(dropIn, objectUrl, options);
                    if (stale()) throw new LoadCancelledError();

                    const mesh = dropIn.splatMesh as SplatMeshLike | null;
                    if (!mesh) throw new Error('场景加载完成但没有可渲染的数据。');
                    mesh.frustumCulled = false;
                    this.splatMesh = mesh;
                    this.localBox = this.computeLocalBox(mesh);
                    this.flipped = false;
                    this.applyOrbitPlacement();
                    return;
                } catch (err) {
                    lastError = err;
                    // Tear down this attempt's viewer.
                    if (this.dropIn === dropIn) {
                        this.dropIn = null;
                        this.splatMesh = null;
                    }
                    this.scene.remove(dropIn);
                    await disposeQuietly(dropIn);
                    if (stale() || err instanceof LoadCancelledError) throw new LoadCancelledError();
                    if (progressive) {
                        // The option (or progressive parsing) threw: retry once without it.
                        console.warn('[mobile] progressiveLoad failed, retrying without it:', err);
                        continue;
                    }
                }
            }
            throw lastError instanceof Error ? lastError : new Error(String(lastError));
        } finally {
            URL.revokeObjectURL(objectUrl);
        }
    }

    private computeLocalBox(mesh: SplatMeshLike): THREE.Box3 {
        try {
            const box = mesh.computeBoundingBox?.(false);
            if (box && isFiniteBox(box) && !box.isEmpty()) return box.clone();
        } catch (e) {
            console.warn('[mobile] computeBoundingBox failed, using default bounds:', e);
        }
        return new THREE.Box3(new THREE.Vector3(-1, -1, -1), new THREE.Vector3(1, 1, 1));
    }

    // --------------------------------------------------------------- placement

    private flipQuaternion(): THREE.Quaternion {
        return this.flipped
            ? new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI)
            : new THREE.Quaternion();
    }

    /** Box of the splat after applying rotation + uniform scale (no translation). */
    private orientedBox(scale: number): THREE.Box3 {
        const box = (this.localBox ?? new THREE.Box3()).clone();
        const m = new THREE.Matrix4().compose(new THREE.Vector3(), this.flipQuaternion(), new THREE.Vector3(scale, scale, scale));
        return box.applyMatrix4(m);
    }

    private setMeshTransform(position: THREE.Vector3, scale: number) {
        const mesh = this.splatMesh;
        if (!mesh) return;
        // Apply directly to the splat mesh (same approach as the portal: parent scale is not reliable).
        mesh.position.copy(position);
        mesh.quaternion.copy(this.flipQuaternion());
        mesh.scale.setScalar(scale);
        mesh.updateMatrixWorld(true);
    }

    /** Identity placement + camera framing for the touch-orbit view. */
    private applyOrbitPlacement() {
        this.setMeshTransform(new THREE.Vector3(), 1);
        this.frameCamera();
    }

    /** Reset the orbit camera to frame the whole splat. */
    public resetView() {
        if (this.renderer.xr.isPresenting) return;
        this.frameCamera();
    }

    private frameCamera() {
        const box = this.orientedBox(1);
        const center = box.getCenter(new THREE.Vector3());
        const size = box.getSize(new THREE.Vector3());
        const radius = Math.max(size.length() / 2, 0.1);

        // Fit the bounding sphere in the narrower of the vertical/horizontal FOV (portrait phones are width-limited).
        const vfov = THREE.MathUtils.degToRad(this.camera.fov);
        const hfov = 2 * Math.atan(Math.tan(vfov / 2) * Math.max(this.camera.aspect, 0.1));
        const dist = Math.max((radius * 1.05) / Math.sin(Math.min(vfov, hfov) / 2), radius * 1.2);
        const dir = new THREE.Vector3(0, 0.25, 1).normalize();
        this.camera.position.copy(center).addScaledVector(dir, dist);
        this.camera.near = THREE.MathUtils.clamp(radius * 0.01, 0.01, 1);
        this.camera.far = Math.max(radius * 60, 100);
        this.camera.updateProjectionMatrix();

        this.controls.target.copy(center);
        this.controls.minDistance = radius * 0.03;
        this.controls.maxDistance = Math.max(radius * 8, dist * 3);
        this.controls.update();
    }

    /** Flip the scene upside down (many captures use a Y-down convention). */
    public flip() {
        if (!this.splatMesh || this.renderer.xr.isPresenting) return;
        this.flipped = !this.flipped;
        this.applyOrbitPlacement();
    }

    // ---------------------------------------------------------------------- XR

    public get isInXR(): boolean {
        return this.renderer.xr.isPresenting;
    }

    public get currentXRMode(): XRImmersiveMode | null {
        return this.xrMode;
    }

    /** Root element handed to `dom-overlay` for immersive-ar. */
    public setOverlayRoot(el: HTMLElement | null) {
        this.overlayRoot = el;
    }

    /**
     * Enter VR/AR. MUST be called synchronously from a user gesture handler (the first
     * `await` inside is `requestSession`). Throws with a user-presentable message on failure.
     */
    public async enterXR(mode: XRImmersiveMode): Promise<void> {
        if (this.xrBusy || this.renderer.xr.isPresenting) return;
        if (!this.splatMesh) throw new Error('请先加载一个场景。');
        const xr = navigator.xr;
        if (!xr) throw new Error('当前浏览器不支持 WebXR。');

        this.xrBusy = true;
        let session: XRSession | null = null;
        try {
            this.xrMode = mode;
            const init: XRSessionInit = { optionalFeatures: ['local-floor'] };
            if (mode === 'immersive-ar') {
                init.optionalFeatures = ['local-floor', 'hit-test', 'dom-overlay'];
                if (this.overlayRoot) {
                    (init as XRSessionInit & { domOverlay?: { root: Element } }).domOverlay = {
                        root: this.overlayRoot,
                    };
                }
            }

            session = await xr.requestSession(mode, init);

            // Prefer local-floor, fall back to local when the runtime does not grant it.
            let floor = true;
            try {
                await session.requestReferenceSpace('local-floor');
            } catch {
                floor = false;
            }
            this.xrUsesFloor = floor;
            this.renderer.xr.setReferenceSpaceType(floor ? 'local-floor' : 'local');
            try {
                await this.renderer.xr.setSession(session);
            } catch (err) {
                if (!floor) throw err;
                // The runtime accepted the probe but rejected the session setup: retry with `local`.
                console.warn('[mobile] local-floor rejected, retrying with local:', err);
                this.xrUsesFloor = false;
                this.renderer.xr.setReferenceSpaceType('local');
                await this.renderer.xr.setSession(session);
            }
        } catch (err) {
            this.xrMode = null;
            if (session) {
                try {
                    await session.end();
                } catch {
                    /* already ended */
                }
            }
            this.restoreAfterXR();
            throw err instanceof Error ? err : new Error(String(err));
        } finally {
            this.xrBusy = false;
        }
    }

    /** Ask the active session to end (UI "exit" button). */
    public async exitXR(): Promise<void> {
        const session = this.renderer.xr.getSession();
        if (session) {
            try {
                await session.end();
            } catch {
                /* ignore */
            }
        }
    }

    private handleXRStart() {
        const mode = this.xrMode;
        if (!mode) return;
        this.controls.enabled = false;
        this.savedOrbit = {
            position: this.camera.position.clone(),
            target: this.controls.target.clone(),
        };
        this.savedClip = { near: this.camera.near, far: this.camera.far };
        this.camera.near = 0.05;
        this.camera.far = 100;
        this.camera.updateProjectionMatrix();

        // Passthrough AR needs a transparent background.
        if (mode === 'immersive-ar') {
            this.scene.background = null;
            this.renderer.setClearColor(0x000000, 0);
        }

        this.hitPlaced = false;
        this.lastHit = null;
        this.placeInFront(mode);

        const session = this.renderer.xr.getSession();
        if (session && mode === 'immersive-ar') void this.setupHitTest(session);
        if (session) session.addEventListener('select', this.onXRSelect);

        this.events.onXRChange?.(true, mode);
    }

    private handleXREnd() {
        const session = this.renderer.xr.getSession();
        session?.removeEventListener('select', this.onXRSelect);
        this.restoreAfterXR();
        this.xrMode = null;
        this.events.onXRChange?.(false, null);
    }

    /** Put everything back into touch-orbit state. Idempotent. */
    private restoreAfterXR() {
        if (this.hitTestSource) {
            try {
                this.hitTestSource.cancel();
            } catch {
                /* ignore */
            }
            this.hitTestSource = null;
        }
        this.hitPlaced = false;
        this.lastHit = null;

        this.scene.background = new THREE.Color(BACKGROUND);
        this.renderer.setClearColor(BACKGROUND, 1);
        this.camera.near = this.savedClip.near;
        this.camera.far = this.savedClip.far;
        this.camera.updateProjectionMatrix();

        if (this.splatMesh) {
            this.setMeshTransform(new THREE.Vector3(), 1);
        }
        if (this.savedOrbit) {
            this.camera.position.copy(this.savedOrbit.position);
            this.controls.target.copy(this.savedOrbit.target);
            this.camera.quaternion.identity();
            this.savedOrbit = null;
        }
        this.controls.enabled = true;
        this.controls.update();
        this.resize();
        // Resume loop in case the tab was hidden during the session.
        this.syncLoopWithVisibility();
    }

    /** Scale the splat to a comfortable size and put it in front of the viewer's start pose. */
    private placeInFront(mode: XRImmersiveMode) {
        if (!this.splatMesh || !this.localBox) return;
        const target = new THREE.Vector3(0, 0, -XR_FRONT_DISTANCE[mode]);
        this.placeAt(mode, target, this.xrUsesFloor ? 0 : -LOCAL_SPACE_EYE_HEIGHT);
    }

    /** Place so the box centre sits at (x, z) of `point` and its bottom rests at `floorY`. */
    private placeAt(mode: XRImmersiveMode, point: THREE.Vector3, floorY: number) {
        const raw = this.orientedBox(1);
        const size = raw.getSize(new THREE.Vector3());
        const maxDim = Math.max(size.x, size.y, size.z);
        const scale = maxDim > 0 ? XR_TARGET_SIZE[mode] / maxDim : 1;
        const box = this.orientedBox(scale);
        const center = box.getCenter(new THREE.Vector3());
        const position = new THREE.Vector3(point.x - center.x, floorY - box.min.y, point.z - center.z);
        this.setMeshTransform(position, scale);
    }

    private async setupHitTest(session: XRSession) {
        try {
            if (typeof session.requestHitTestSource !== 'function') return;
            const viewerSpace = await session.requestReferenceSpace('viewer');
            const source = await session.requestHitTestSource?.({ space: viewerSpace });
            if (!source) return;
            if (this.renderer.xr.getSession() !== session) {
                source.cancel();
                return;
            }
            this.hitTestSource = source;
        } catch (err) {
            // Hit-test is optional: keep the splat where placeInFront() put it.
            console.warn('[mobile] hit-test unavailable, keeping fixed placement:', err);
            this.hitTestSource = null;
        }
    }

    private updateHitTest(xrFrame: XRFrame) {
        const source = this.hitTestSource;
        const mode = this.xrMode;
        const refSpace = this.renderer.xr.getReferenceSpace();
        if (!source || !refSpace || mode !== 'immersive-ar' || typeof xrFrame.getHitTestResults !== 'function') return;
        const results = xrFrame.getHitTestResults(source);
        if (results.length === 0) return;
        const pose = results[0].getPose(refSpace);
        if (!pose) return;
        const p = pose.transform.position;
        this.lastHit = new THREE.Vector3(p.x, p.y, p.z);
        if (!this.hitPlaced) {
            // First hit: snap the splat onto the detected surface in front of the user.
            this.hitPlaced = true;
            this.placeAt(mode, this.lastHit, this.lastHit.y);
        }
    }

    /** Tap in AR re-places the splat on the surface currently under the reticle ray. */
    private readonly onXRSelect = () => {
        const mode = this.xrMode;
        if (mode === 'immersive-ar' && this.lastHit) {
            this.placeAt(mode, this.lastHit, this.lastHit.y);
        }
    };

    // ------------------------------------------------------------------- debug

    /** Plain-data snapshot for tests / vConsole (`window.__mobileDebug.state()`). */
    public debugState() {
        const mesh = this.splatMesh;
        return {
            running: this.running,
            hasSplat: this.hasSplat,
            inXR: this.isInXR,
            xrMode: this.xrMode,
            xrUsesFloor: this.xrUsesFloor,
            hitTest: this.hitTestSource !== null,
            flipped: this.flipped,
            pixelRatio: this.renderer.getPixelRatio(),
            camera: this.camera.position.toArray(),
            target: this.controls.target.toArray(),
            distance: this.camera.position.distanceTo(this.controls.target),
            splatPosition: mesh ? mesh.position.toArray() : null,
            splatScale: mesh ? mesh.scale.x : null,
            splatCount: mesh?.getSplatCount?.() ?? 0,
        };
    }

    // ----------------------------------------------------------------- dispose

    public async dispose(): Promise<void> {
        if (this.disposed) return;
        this.disposed = true;
        this.stop();
        window.removeEventListener('resize', this.onResize);
        window.removeEventListener('orientationchange', this.onResize);
        document.removeEventListener('visibilitychange', this.onVisibility);
        this.resizeObserver?.disconnect();
        this.renderer.domElement.removeEventListener('webglcontextlost', this.onContextLost);
        await this.exitXR();
        await this.unload();
        this.controls.dispose();
        this.renderer.dispose();
        this.renderer.domElement.remove();
    }
}

/** Dispose a DropInViewer without ever throwing or blocking for long (dispose waits on pending loads). */
async function disposeQuietly(dropIn: DropInViewer): Promise<void> {
    try {
        await Promise.race([
            dropIn.dispose().catch(() => undefined), // aborted downloads reject; expected
            new Promise<void>((resolve) => setTimeout(resolve, DISPOSE_TIMEOUT_MS)),
        ]);
    } catch {
        /* ignore */
    }
}

function isAbortError(err: unknown): boolean {
    return err instanceof DOMException && err.name === 'AbortError';
}

function isFiniteBox(b: THREE.Box3): boolean {
    return [b.min.x, b.min.y, b.min.z, b.max.x, b.max.y, b.max.z].every(Number.isFinite);
}
