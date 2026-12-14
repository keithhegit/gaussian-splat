import * as THREE from 'three';
import { exhibits, findExhibit } from './exhibits';
import { Preview } from './Preview';
import { PortalSystem } from './PortalSystem';

export class XRManager {
    public scene: THREE.Scene;
    public camera: THREE.PerspectiveCamera;
    public renderer: THREE.WebGLRenderer;
    
    private reticle: THREE.Mesh;
    private hitTestSource: any = null; // XRHitTestSource type definition might be missing in basic types
    private hitTestSourceRequested: boolean = false;
    private hasPlaced: boolean = false; // Flag for auto-placement
    private isStartingSession: boolean = false;
    
    private portalSystem: PortalSystem;
    private preview: Preview;
    private currentKey = '';
    private controller: THREE.XRTargetRaySpace;
    // (kept for future platform-specific UI, but unused right now)
    // private readonly isAndroid: boolean =
    //     typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent);

    // Config for scenes
    private readonly SCENES: Record<string, string> = {
        ...Object.fromEntries(exhibits.flatMap(card => card.variants.map(v => [v.key, v.url]))),
        cthulhu_hall: 'https://glb.keithhe.com/ar/spz/cthulhu_hall.spz',
        planet: 'https://glb.keithhe.com/ar/spz/planet.spz',
        'color-trees': 'https://glb.keithhe.com/ar/spz/color-trees.spz',
        'game-snow': 'https://glb.keithhe.com/ar/spz/game-snow.spz',
        'sci-fi-pryamid': 'https://glb.keithhe.com/ar/spz/sci-fi-pryamid.spz',
        throne: 'https://glb.keithhe.com/ar/spz/throne.spz',
        wedding: 'https://glb.keithhe.com/ar/spz/wedding.spz',
        xmas_tree: 'https://glb.keithhe.com/ar/spz/xmas_tree.spz',
    };

    constructor() {
        // 1. Setup Scene
        this.scene = new THREE.Scene();

        // 2. Setup Camera
        this.camera = new THREE.PerspectiveCamera(70, window.innerWidth / window.innerHeight, 0.01, 20);

        // 3. Setup Renderer
        // IMPORTANT: enable stencil buffer for "portal mask" clipping (88afca3 baseline behavior)
        this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, stencil: true });
        this.renderer.setPixelRatio(window.devicePixelRatio);
        this.renderer.setSize(window.innerWidth, window.innerHeight);
        this.renderer.localClippingEnabled = true;
        this.renderer.xr.enabled = true;
        // WebXR Viewer / iOS runtimes may not support `local-floor`. Use `local` to avoid session failure.
        // This matches the stable behavior we want (hit-test + portal placement) without requiring floor alignment.
        this.renderer.xr.setReferenceSpaceType('local');
        document.body.appendChild(this.renderer.domElement);
        this.preview = new Preview(this.camera, this.renderer.domElement);

        // 4. Setup Lighting
        const light = new THREE.HemisphereLight(0xffffff, 0xbbbbff, 1);
        light.position.set(0.5, 1, 0.25);
        this.scene.add(light);

        // 5. Setup Reticle
        this.reticle = this.createReticle();
        this.scene.add(this.reticle);
        
        // 6. Setup Portal System
        this.portalSystem = new PortalSystem();
        this.scene.add(this.portalSystem.group);

        // Optional debugging from vConsole:
        // - Add `?debugPortal=1` to enable periodic logs
        // - Call `window.__portalDebug.dump()` anytime
        if (typeof window !== 'undefined') {
            // @ts-ignore
            window.__portalDebug = {
                dump: () => {
                    // In this three.js version, getCamera() takes no args and returns the XR ArrayCamera.
                    const xrCamera = this.renderer.xr.getCamera() as unknown as THREE.Camera;
                    // Force one update tick so cameraLocalZ is fresh
                    this.portalSystem.update(xrCamera);
                    const state = this.portalSystem.debugDump();
                    console.log('[PortalDebug][dump]', state);
                    return state;
                },
            };
        }

        // 7. Setup Controller (Input)
        this.controller = this.renderer.xr.getController(0);
        this.controller.addEventListener('select', this.onSelect.bind(this));
        this.scene.add(this.controller);

        // One user gesture must start at most one session.
        const overlay = document.getElementById('overlay');
        // Custom Start Logic
        const startPrompt = document.getElementById('start-prompt') as HTMLElement | null;
        const startButton = document.getElementById('start-ar') as HTMLButtonElement | null;
        const startError = document.getElementById('start-error') as HTMLElement | null;

        // Keep UI in sync with XR session lifecycle.
        this.renderer.xr.addEventListener('sessionstart', () => {
            this.isStartingSession = false;
            this.hasPlaced = false;
            this.preview.show();
            this.scene.background = null;
            this.portalSystem.setPreview(false);
            document.body.classList.add('immersive');
            if (startPrompt) startPrompt.style.display = 'none';
        });
        this.renderer.xr.addEventListener('sessionend', () => {
            this.isStartingSession = false;
            this.hasPlaced = false;
            this.hitTestSource = null;
            this.hitTestSourceRequested = false;
            document.body.classList.remove('immersive');
            this.showPreview();
            if (startPrompt) startPrompt.style.display = 'flex';
        });
        document.getElementById('end-ar')!.onclick = () => void this.renderer.xr.getSession()?.end();

        const handleShowStartError = (msg: string) => {
            console.warn('[XRManager] AR start failed:', msg);
            if (!startError) return;
            startError.style.display = 'block';
            startError.textContent = msg;
        };

        const handleHideStartError = () => {
            if (!startError) return;
            startError.style.display = 'none';
            startError.textContent = '';
        };

        const handleStartAR = async () => {
            handleHideStartError();

            // Single-flight + avoid starting a second active session.
            if (this.isStartingSession) return;
            if (this.renderer.xr.getSession()) {
                if (startPrompt) startPrompt.style.display = 'none';
                return;
            }

            const xr = (navigator as any)?.xr;
            console.log('[XRManager] UA:', navigator.userAgent);
            console.log('[XRManager] userActivation:', (navigator as any)?.userActivation);

            if (!xr) {
                handleShowStartError(
                    '当前浏览器未提供 WebXR，请在支持 AR 的手机浏览器中打开。'
                );
                return;
            }

            this.isStartingSession = true;

            // Prefer direct requestSession from a trusted user gesture (fixes Android where synthetic click may fail).
            const sessionInit: any = {
                requiredFeatures: ['hit-test'],
                optionalFeatures: ['dom-overlay'],
                domOverlay: { root: overlay! },
            };

            try {
                const supportPromise = xr.isSessionSupported?.('immersive-ar');
                if (supportPromise && typeof supportPromise.then === 'function') {
                    supportPromise
                        .then((supported: boolean) => {
                            console.log('[XRManager] isSessionSupported(immersive-ar):', supported);
                        })
                        .catch((e: unknown) => {
                            console.log('[XRManager] isSessionSupported check failed:', e);
                        });
                }
            } catch (e) {
                console.log('[XRManager] isSessionSupported check failed:', e);
            }

            try {
                // Ensure we don't request an unsupported reference space type (e.g. `local-floor` on WebXR Viewer).
                this.renderer.xr.setReferenceSpaceType('local');
                const session = await xr.requestSession('immersive-ar', sessionInit);
                try {
                    await this.renderer.xr.setSession(session);
                } catch (setErr) {
                    // Some runtimes already have a session active by the time we set it (or throw odd DOMExceptions).
                    // Treat "second active session" as non-fatal.
                    const name = (setErr as any)?.name;
                    const msg = setErr instanceof Error ? setErr.message : String(setErr);
                    const isAlreadyActive =
                        name === 'InvalidStateError' || msg.includes('second active session') || msg.includes('Second active session');

                    const isLocalFloorUnsupported =
                        msg.includes('local-floor reference space is not supported') ||
                        msg.includes('local-floor') && msg.includes('not supported');

                    if (!isAlreadyActive && isLocalFloorUnsupported) {
                        // Retry with local reference space.
                        this.renderer.xr.setReferenceSpaceType('local');
                        await this.renderer.xr.setSession(session);
                    } else if (!this.renderer.xr.isPresenting) {
                        await session.end().catch(() => {});
                        throw setErr;
                    }
                }
                if (startPrompt) startPrompt.style.display = 'none';
                return;
            } catch (err) {
                const msg = err instanceof Error ? err.message : String(err);
                const unsupported = (err as Error)?.name === 'NotSupportedError';
                handleShowStartError(unsupported ? '当前设备不支持 WebXR AR，请在支持 AR 的手机浏览器中打开。' : `无法启动 AR：${msg}`);
                if (startPrompt) startPrompt.style.display = 'flex';
            } finally {
                // sessionstart event will also clear this; keep it safe in failure paths.
                this.isStartingSession = false;
            }
        };

        if (startButton) {
            startButton.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                void handleStartAR();
            });
        } else if (startPrompt) {
            // Safety fallback
            startPrompt.addEventListener('click', () => void handleStartAR());
        }

        // 9. Event Listeners
        window.addEventListener('resize', this.onWindowResize.bind(this));

        // 10. UI Binding
        this.setupSceneSelection();
    }

    private setupSceneSelection() {
        const cards = document.querySelectorAll('.scene-card');
        const actions = document.querySelectorAll('.scene-action');
        const selectionScreen = document.getElementById('scene-selection-screen');
        const loadingScreen = document.getElementById('loading-screen');
        const loadingText = loadingScreen?.querySelector('.loading-text') as HTMLElement | null;
        const arUi = document.getElementById('ar-ui');
        const sceneSelector = document.getElementById('scene-selector') as HTMLSelectElement;

        let loading = false;
        const back = () => {
            if (loading || this.renderer.xr.isPresenting) return;
            this.currentKey = '';
            this.preview.show();
            this.scene.background = null;
            this.portalSystem.setPreview(false);
            void this.portalSystem.clear();
            document.body.classList.remove('preview');
            if (arUi) arUi.style.display = 'none';
            if (selectionScreen) selectionScreen.style.display = 'flex';
            const address = new URL(window.location.href);
            address.searchParams.delete('scene');
            history.replaceState(null, '', address);
        };
        document.getElementById('back-scenes')!.onclick = back;
        sceneSelector.onchange = () => void handlePickScene(sceneSelector.value);
        const handlePickScene = async (sceneKey: string) => {
            if (loading || !Object.prototype.hasOwnProperty.call(this.SCENES, sceneKey)) return;
            loading = true;
            sceneSelector.disabled = true;
            document.getElementById('start-error')!.style.display = 'none';

            // Show Loading
            if (selectionScreen) selectionScreen.style.display = 'none';
            if (loadingScreen) loadingScreen.style.display = 'flex';
            if (loadingText) loadingText.textContent = '平行宇宙正在加载中...';

            // Update internal state and AR UI selector
            if (sceneSelector) sceneSelector.value = sceneKey;

            try {
                const item = findExhibit(sceneKey);
                await this.portalSystem.load(this.SCENES[sceneKey], item?.kind);
                this.currentKey = sceneKey;
                if (!this.renderer.xr.isPresenting) this.showPreview();
                const address = new URL(window.location.href);
                address.searchParams.set('scene', sceneKey);
                history.replaceState(null, '', address);
                if (loadingScreen) loadingScreen.style.display = 'none';
                if (arUi) arUi.style.display = 'block';
            } catch (err) {
                console.error('[XRManager] Scene load failed:', err);
                if (loadingText) {
                    const msg = err instanceof Error ? err.message : String(err);
                    loadingText.textContent = `加载失败：${msg}\n点击返回`;
                }
                if (loadingScreen) {
                    loadingScreen.onclick = () => {
                        const session = this.renderer.xr.getSession();
                        if (session) void session.end().then(back);
                        else back();
                        loadingScreen.style.display = 'none';
                        loadingScreen.onclick = null;
                    };
                }
            } finally {
                loading = false;
                sceneSelector.disabled = false;
            }
        };

        cards.forEach(card => {
            card.addEventListener('click', async () => {
                const sceneKey = card.getAttribute('data-scene') ?? '';
                await handlePickScene(sceneKey);
            });
        });

        actions.forEach(btn => {
            btn.addEventListener('click', async (e) => {
                e.preventDefault();
                e.stopPropagation();
                const sceneKey = (btn as HTMLElement).getAttribute('data-scene') ?? '';
                await handlePickScene(sceneKey);
            });
        });
        const key = new URLSearchParams(location.search).get('scene');
        if (key) void handlePickScene(key);
    }

    private showPreview() {
        const kind = findExhibit(this.currentKey)?.kind;
        document.body.classList.toggle('preview', !!kind);
        this.scene.background = kind ? new THREE.Color(0x17181c) : null;
        this.preview.show(kind);
        this.portalSystem.setPreview(!!kind);
    }

    private onSelect() {
        if (this.reticle.visible) {
            const position = new THREE.Vector3();
            position.setFromMatrixPosition(this.reticle.matrix);
            this.portalSystem.place(position, this.camera);
        }
    }

    private createReticle(): THREE.Mesh {
        const geometry = new THREE.RingGeometry(0.15, 0.2, 32).rotateX(-Math.PI / 2);
        const material = new THREE.MeshBasicMaterial({ color: 0x00ff00 }); // Green
        const reticle = new THREE.Mesh(geometry, material);
        reticle.matrixAutoUpdate = false;
        reticle.visible = false;
        return reticle;
    }

    private onWindowResize() {
        this.camera.aspect = window.innerWidth / window.innerHeight;
        this.camera.updateProjectionMatrix();
        this.renderer.setSize(window.innerWidth, window.innerHeight);
        this.preview.resize();
    }

    public start() {
        this.renderer.setAnimationLoop(this.render.bind(this));
    }

    private render(_timestamp: number, frame: any) {
        if (frame) {
            const referenceSpace = this.renderer.xr.getReferenceSpace();
            const session = this.renderer.xr.getSession() as any;

            if (this.hitTestSourceRequested === false && session) {
                // Mark as requested immediately to avoid re-requesting each frame on failures (prevents TypeError spam).
                this.hitTestSourceRequested = true;
                session
                    .requestReferenceSpace('viewer')
                    .then((viewerSpace: any) => session.requestHitTestSource({ space: viewerSpace }))
                    .then((source: any) => {
                        this.hitTestSource = source;
                    })
                    .catch((err: unknown) => {
                        console.warn('[XRManager] Hit-test init failed (continuing without reticle):', err);
                        this.hitTestSource = null;
                    });

                session.addEventListener('end', () => {
                    this.hitTestSourceRequested = false;
                    this.hitTestSource = null;
                });
            }

            if (this.hitTestSource && referenceSpace && typeof frame.getHitTestResults === 'function') {
                const hitTestResults = frame.getHitTestResults(this.hitTestSource);

                if (hitTestResults.length > 0) {
                    const hit = hitTestResults[0];
                    const pose = hit.getPose(referenceSpace);
                    
                    if (pose) {
                        // this.reticle.visible = true;
                        // this.reticle.matrix.fromArray(pose.transform.matrix);
                        
                        // Auto-place if not yet placed
                        if (!this.hasPlaced) {
                            this.hasPlaced = true;
                            const position = new THREE.Vector3();
                            // Use the hit test pose directly for placement, no need for reticle
                            const matrix = new THREE.Matrix4().fromArray(pose.transform.matrix);
                            position.setFromMatrixPosition(matrix);
                            
                            const eye = this.renderer.xr.getCamera().cameras[0] ?? this.camera;
                            this.portalSystem.place(position, eye);
                        }
                    }
                }
            }
        }

        // In WebXR, `this.camera` (the base camera) does NOT reliably track the XR viewer pose.
        // Use the XR camera (ArrayCamera) so portal inside/outside logic works correctly.
        // In this three.js version, getCamera() takes no args and returns the XR ArrayCamera.
        const xrCamera = this.renderer.xr.getCamera() as unknown as THREE.Camera;
        this.portalSystem.update(xrCamera);
        this.renderer.render(this.scene, this.camera);
    }

    public getReticle(): THREE.Mesh {
        return this.reticle;
    }
}
