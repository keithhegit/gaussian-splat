import * as THREE from 'three';
import { DropInViewer, SceneRevealMode } from '@mkkellogg/gaussian-splats-3d';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

export class PortalSystem {
    public group: THREE.Group;
    private mask: THREE.Mesh;
    private frame: THREE.Object3D | null = null;
    private viewer: DropInViewer | null = null;
    private content: THREE.Object3D | null = null;
    private kind?: 'room' | 'portrait';
    private preview = false;
    private readonly doorwayPlane = new THREE.Plane();
    private readonly roomCut = { value: 30 };
    private readonly clock = new THREE.Clock();
    private mixer: THREE.AnimationMixer | null = null;
    private storedAction: THREE.AnimationAction | null = null;
    
    private isLoading: boolean = false;
    private isInside: boolean = false;
    private lastCameraLocalZ: number | null = null;
    private lastStencilEnabled: boolean = true;
    private lastDebugLogAtMs: number = 0;
    private readonly debugPortalEnabled: boolean =
        typeof window !== 'undefined' &&
        new URLSearchParams(window.location.search).get('debugPortal') === '1';
    private readonly urlParams: URLSearchParams | null =
        typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;

    // IMPORTANT: three.js Object3D.lookAt aligns the object's +Z toward the target.
    // With our `group.lookAt(camera)`, camera is on local +Z side (OUTSIDE).
    // Therefore, "inside" is local -Z, so we place the splat at negative Z behind the portal plane.
    private readonly viewerBehindDoorZ = -0.9; // put splat behind the door so user starts OUTSIDE
    // Portal opening size in meters (tuned to sit INSIDE the visible door frame)
    private readonly portalOpeningWidth = 0.68;
    private readonly portalOpeningHeight = 1.75;
    // Fit padding (leave margin so splat doesn't touch the frame edges).
    // User requested: "take the 673b926 fit scale and then * 0.7" (single-stage).
    // 673b926 used padding ~= 0.92, so we bake the multiplier into padding: 0.92 * 0.7 = 0.644.
    private readonly portalFitPadding = 0.644;
    // Door GLB alignment note: the frame appears aligned toward bottom-left.
    // We keep the portal pivot stable (center-bottom), but align the *content* to the bottom-left edge.
    private readonly portalAnchor: 'centerBottom' | 'bottomLeft' = 'bottomLeft';
    // Shrink the portal OPENING (mask) relative to current baseline so it fits inside the frame.
    // Default is 0.75 (user verified), but can be overridden via URL: `?openingScale=0.1..1.0`
    private readonly portalOpeningScaleDefault = 0.75;
    // Fine-tune horizontal alignment (meters). Positive moves opening/content to the RIGHT.
    // URL override: `?openingOffsetX=0.02` (clamped to [-0.20, 0.20])
    // Stable default (user-verified): +0.05m
    private readonly portalOpeningOffsetXDefault = 0.05;
    // Match 88a38b7 convention:
    // - Outside (in front of portal): cameraLocal.z > +threshold
    // - Inside  (behind portal):      cameraLocal.z < -threshold
    private readonly outsideThresholdZ = 0.12;
    private readonly insideThresholdZ = -0.12;

    constructor() {
        this.group = new THREE.Group();
        this.group.visible = false; // Hidden until placed

        // Portal Mask (88afca3 baseline): write stencil ref=1 for the door opening.
        // NOTE: This requires the renderer to be created with `{ stencil: true }`.
        const openingWidth = this.getPortalOpeningWidth();
        const openingHeight = this.getPortalOpeningHeight();
        const openingOffsetX = this.getPortalOpeningOffsetX();
        const maskGeo = new THREE.PlaneGeometry(openingWidth, openingHeight);
        // Bottom at y=0, centered in X (pivot remains center-bottom)
        // If door is bottom-left aligned, shift opening in +X so left edge stays anchored while shrinking.
        maskGeo.translate(openingOffsetX, openingHeight / 2, 0);
        const maskMat = new THREE.MeshBasicMaterial({
            color: 0x000000,
            colorWrite: false,
            depthWrite: false,
            depthTest: false,
            side: THREE.DoubleSide,
            stencilWrite: true,
            stencilRef: 1,
            stencilFunc: THREE.AlwaysStencilFunc,
            stencilZPass: THREE.ReplaceStencilOp,
        });
        this.mask = new THREE.Mesh(maskGeo, maskMat);
        this.mask.renderOrder = 0;
        this.group.add(this.mask);

        // Determine Door URL (splat URL is chosen by the user on the entry screen and loaded on-demand).
        const DEFAULT_DOOR_URL = 'https://glb.keithhe.com/ar/door/door-84s5k3c8k4.glb';

        let doorUrl = import.meta.env.VITE_DOOR_URL;

        if (!doorUrl) {
            const baseUrl = import.meta.env.VITE_ASSETS_URL;
            if (baseUrl) {
                const slash = baseUrl.endsWith('/') ? '' : '/';
                doorUrl = `${baseUrl}${slash}door_frame.glb`; // Fallback to standard name if using generic asset base
            } else {
                doorUrl = DEFAULT_DOOR_URL;
            }
        }

        console.log(`[PortalSystem] Loading Door from: ${doorUrl}`);
        if (this.debugPortalEnabled) {
            console.log('[PortalDebug][boot]', {
                href: typeof window !== 'undefined' ? window.location.href : null,
                // @ts-ignore
                buildId: typeof __BUILD_ID__ !== 'undefined' ? __BUILD_ID__ : null,
                opening: { w: this.getPortalOpeningWidth(), h: this.getPortalOpeningHeight() },
                padding: this.portalFitPadding,
                anchor: this.portalAnchor,
            });
        }

        // 3. Frame (The "Door") - Load GLB
        const gltfLoader = new GLTFLoader();
        gltfLoader.load(doorUrl, (gltf) => {
            this.frame = gltf.scene;
            this.frame.renderOrder = 2;
            
            // Animation Setup
            if (gltf.animations && gltf.animations.length > 0) {
                console.log(`[PortalSystem] Found ${gltf.animations.length} animations in door model.`);
                this.mixer = new THREE.AnimationMixer(this.frame);
                // Setup the first animation but DO NOT play it yet
                const action = this.mixer.clipAction(gltf.animations[0]);
                action.setLoop(THREE.LoopOnce, 1);
                action.clampWhenFinished = true;
                action.timeScale = 1.0; // Normal speed (faster than 0.5)
                
                // Reset to frame 0 and stop
                action.reset();
                action.stop();
                
                this.storedAction = action;
            }

            this.frame.traverse((child: any) => {
                 if (child.isMesh) {
                     child.renderOrder = 2;
                     if (child.material) {
                         child.material.depthTest = true;
                     }
                 }
            });
            
            // Keep the frame just behind the mask plane.
            this.frame.position.z = -0.02;
            this.frame.visible = this.mask.visible;
            this.group.add(this.frame);
            if (this.group.visible && this.frame.visible) this.playDoorAnimation();
        }, undefined, (error) => {
             console.warn("Failed to load door_frame.glb, falling back to wireframe", error);
             // Fallback to wireframe
             const frameGeo = new THREE.BoxGeometry(1.1, 2.1, 0.1);
             frameGeo.translate(0, 1.05, 0);
             const frameMat = new THREE.MeshBasicMaterial({ color: 0xffff00, wireframe: true });
             this.frame = new THREE.Mesh(frameGeo, frameMat);
             this.frame.renderOrder = 2;
             this.frame.visible = this.mask.visible;
             this.group.add(this.frame);
        });
    }

    private showFrame(visible: boolean) {
        this.mask.visible = visible;
        if (this.frame) this.frame.visible = visible;
    }

    public setPreview(enabled: boolean) {
        this.preview = enabled;
        this.group.visible = enabled;
        if (enabled) {
            this.group.position.set(0, 0, 0);
            this.group.quaternion.identity();
        }
        this.lastCameraLocalZ = null;
        this.isInside = false;
        this.showFrame(!enabled && this.kind !== 'portrait');
        this.alignContent();
    }

    private alignContent() {
        if (!this.content) return;
        const root = this.viewer ?? this.content;
        if (this.kind === 'room') {
            // The entry point is in the room, not at the centre of its exterior bounds.
            root.position.set(0, 0, this.preview ? 0 : -1.53);
        } else if (this.kind === 'portrait') {
            // In AR the portrait stands on the hit plane, not inside a miniature doorway.
            root.position.set(0, this.preview ? 0 : .86, 0);
        }
        this.setContentStencil(!this.preview && this.kind !== 'portrait' && !this.isInside);
    }

    public place(position: THREE.Vector3, camera: THREE.Camera) {
        this.group.position.copy(position);
        this.group.visible = true;

        // Y-Axis Billboarding
        const targetPos = new THREE.Vector3();
        camera.getWorldPosition(targetPos);
        targetPos.y = position.y; // Keep target on same level as portal

        this.group.lookAt(targetPos);

        // Placement always starts OUTSIDE.
        this.isInside = false;
        this.alignContent();

        // Play Door Animation if available
        if (this.kind !== 'portrait') this.playDoorAnimation();
    }

    private playDoorAnimation() {
        if (this.storedAction) {
            this.storedAction.reset();
            this.storedAction.play();
        }
    }

    public update(camera: THREE.Camera) {
        // Update Animation
        if (this.mixer) {
            this.mixer.update(Math.min(this.clock.getDelta(), .1));
        }

        if (this.preview || this.kind === 'portrait' || !this.group.visible || !this.content) return;

        // Ensure matrices are current before converting coordinates
        this.group.updateMatrixWorld(true);

        // Minimal inside/outside switch:
        // - Outside (in front of portal): clip splat to the door opening (stencil)
        // - Inside  (behind portal): show full splat so the store doesn't "disappear"
        const cameraWorld = new THREE.Vector3();
        const effectiveCamera = (camera as any)?.isArrayCamera ? (camera as any).cameras?.[0] : camera;
        if (!effectiveCamera) return;
        effectiveCamera.updateMatrixWorld(true);
        effectiveCamera.getWorldPosition(cameraWorld);
        const cameraLocal = this.group.worldToLocal(cameraWorld);
        this.lastCameraLocalZ = cameraLocal.z;

        // Inside (behind the portal)
        if (cameraLocal.z < this.insideThresholdZ) {
            if (!this.isInside) {
                this.isInside = true;
                this.setContentStencil(false);
            }
            this.maybeDebugLog('inside');
            return;
        }

        // Outside (in front of the portal)
        if (cameraLocal.z > this.outsideThresholdZ) {
            if (this.isInside) {
                this.isInside = false;
                this.setContentStencil(true);
            }
            this.maybeDebugLog('outside');
        }
    }
    
    public async clear() {
        const viewer = this.viewer;
        const root = viewer ?? this.content;
        this.content = null;
        this.viewer = null;
        if (!root) return;
        this.group.remove(root);
        if (viewer) {
            await viewer.dispose();
        } else {
            const materials = new Set<THREE.Material>();
            root.traverse(node => {
                if (!(node instanceof THREE.Mesh)) return;
                node.geometry.dispose();
                for (const material of [node.material].flat()) materials.add(material);
            });
            materials.forEach(material => {
                for (const v of Object.values(material)) if (v instanceof THREE.Texture) v.dispose();
                material.dispose();
            });
        }
    }

    public async load(url: string, kind?: 'room' | 'portrait') {
        if (this.isLoading) throw new Error('场景正在加载');
        this.isLoading = true;
        try {
            await this.clear();
            this.kind = kind;
            this.isInside = false;
            if (url.endsWith('.glb')) {
                const gltf = await new GLTFLoader().loadAsync(url);
                this.content = gltf.scene;
                this.group.add(this.content);
                this.content.traverse(node => { node.renderOrder = 1; });
            } else {
                const viewer = new DropInViewer({
                    sharedMemoryForWorkers: false,
                    optimizeSplatData: !kind,
                    sphericalHarmonicsDegree: kind === 'portrait' ? 1 : 0,
                    sceneRevealMode: kind ? SceneRevealMode.Instant : SceneRevealMode.Default,
                    halfPrecisionCovariancesOnGPU: kind === 'room',
                });
                this.viewer = viewer;
                // Full-body Brush capture: match the SPZ orientation, centre and 1.72 m height.
                const transform = url.endsWith('/suturwraith_splat_full.ply') ? {
                    rotation: [.994516659, -.000229411, .104528267, .00322562],
                    scale: [1 / 3, 1 / 3, 1 / 3],
                    position: [-.716437057, .023333333, 3.330490229],
                } : {};
                await viewer.addSplatScene(url, { showLoadingUI: false, ...transform });
                const splats = viewer.splatMesh;
                if (!splats) throw new Error('模型未载入');
                this.content = splats;
                if (kind) this.clipScan(splats.material as THREE.ShaderMaterial, kind);
                splats.frustumCulled = false;
                splats.renderOrder = 1;
                if (kind === 'portrait' && !this.preview && this.group.visible) {
                    // On XR format switches the eye can stay near the local origin.
                    // 0.4.7 skips the first sort there until the phone moves 1 m.
                    const afterRender = splats.onAfterRender;
                    splats.onAfterRender = () => {
                        splats.onAfterRender = afterRender;
                        void viewer.viewer.runSplatSort(true, true);
                    };
                }
                this.group.add(viewer);
                if (!kind) this.applyDeferredFit(viewer, splats);
            }
            const reveal = !this.preview && kind !== 'portrait' && !this.mask.visible;
            this.showFrame(!this.preview && kind !== 'portrait');
            this.alignContent();
            if (reveal && this.group.visible) this.playDoorAnimation();
        } catch (err) {
            await this.clear();
            throw err;
        } finally {
            this.isLoading = false;
        }
    }

    // gaussian-splats-3d 0.4.7 supplies centre and covariance in scene-local metres.
    private clipScan(material: THREE.ShaderMaterial, kind: 'room' | 'portrait') {
        const marker = 'mat3 J;';
        if (!material.vertexShader.includes(marker)) throw new Error('不兼容的高斯着色器');
        material.uniforms.roomCut = this.roomCut;
        // The orbit was filmed against #2a2a2a. Discard the residual neutral
        // backdrop (especially below the toes), not the dark red hair.
        const reject = kind === 'room'
            ? 'splatCenter.z > roomCut'
            : `any(greaterThan(abs(splatCenter), vec3(.792, .924, .504))) ||
               Vrk[0][0] + Vrk[1][1] + Vrk[2][2] > .0064 ||
               distance(uintToRGBAVec(sampledCenterColor.r).rgb, vec3(42.0/255.0)) < .065`;
        material.vertexShader = 'uniform float roomCut;\n' + material.vertexShader.replace(marker, `
            if (${reject}) {
                gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
                return;
            }
            mat3 J;`);
    }

    private applyDeferredFit(viewer: THREE.Object3D, splatRoot: THREE.Object3D) {
        this.fitSplatToPortal(viewer, splatRoot);

        if (typeof requestAnimationFrame !== 'undefined') {
            requestAnimationFrame(() => this.fitSplatToPortal(viewer, splatRoot));
        }

        setTimeout(() => this.fitSplatToPortal(viewer, splatRoot), 200);
    }
    
    private getPortalOpeningWidth() {
        const raw = this.urlParams?.get('openingScale');
        const scale = raw ? Number(raw) : this.portalOpeningScaleDefault;
        const safeScale = Number.isFinite(scale) ? THREE.MathUtils.clamp(scale, 0.1, 1.0) : 1.0;
        return this.portalOpeningWidth * safeScale;
    }

    private getPortalOpeningHeight() {
        const raw = this.urlParams?.get('openingScale');
        const scale = raw ? Number(raw) : this.portalOpeningScaleDefault;
        const safeScale = Number.isFinite(scale) ? THREE.MathUtils.clamp(scale, 0.1, 1.0) : 1.0;
        return this.portalOpeningHeight * safeScale;
    }

    private getPortalOpeningOffsetX() {
        if (this.portalAnchor !== 'bottomLeft') return 0;
        const raw = this.urlParams?.get('openingScale');
        const scale = raw ? Number(raw) : this.portalOpeningScaleDefault;
        const safeScale = Number.isFinite(scale) ? THREE.MathUtils.clamp(scale, 0.1, 1.0) : 1.0;
        const scaledWidth = this.portalOpeningWidth * safeScale;
        // Keep original LEFT edge fixed while shrinking:
        // leftEdge = center - width/2 should remain constant
        // => center must shift LEFT by half the width delta
        const baseAnchorOffsetX = -(this.portalOpeningWidth - scaledWidth) / 2;

        const overrideRaw = this.urlParams?.get('openingOffsetX');
        const override = overrideRaw ? Number(overrideRaw) : this.portalOpeningOffsetXDefault;
        const safeOverride = Number.isFinite(override) ? THREE.MathUtils.clamp(override, -0.2, 0.2) : 0;

        return baseAnchorOffsetX + safeOverride;
    }

    private fitSplatToPortal(viewer: THREE.Object3D, splatRoot: THREE.Object3D) {
        if (viewer !== this.viewer) return;
        // IMPORTANT:
        // Some gaussian-splats-3d setups effectively ignore parent scale.
        // Apply transforms directly to the splat root for guaranteed effect.
        viewer.scale.setScalar(1);
        viewer.position.set(0, 0, this.viewerBehindDoorZ);

        // Reset splat transforms to compute stable bounds
        splatRoot.scale.setScalar(1);
        splatRoot.position.set(0, 0, 0);
        splatRoot.updateMatrixWorld(true);

        const bounds = new THREE.Box3().setFromObject(splatRoot);
        const size = new THREE.Vector3();
        bounds.getSize(size);

        if (!Number.isFinite(size.x) || !Number.isFinite(size.y) || size.x <= 0 || size.y <= 0) {
            if (this.debugPortalEnabled) {
                console.log('[PortalDebug][fit-skip]', { size: { x: size.x, y: size.y, z: size.z } });
            }
            return;
        }

        const openingWidth = this.getPortalOpeningWidth();
        const openingHeight = this.getPortalOpeningHeight();

        // Single-stage fit scale (673b926 fit scale * 0.7 is baked into `portalFitPadding`)
        const scaleToFit = Math.min(openingWidth / size.x, openingHeight / size.y) * this.portalFitPadding;
        if (!Number.isFinite(scaleToFit) || scaleToFit <= 0) return;

        const clampedScale = THREE.MathUtils.clamp(scaleToFit, 0.01, 50);
        splatRoot.scale.setScalar(clampedScale);

        if (this.debugPortalEnabled) {
            console.log('[PortalDebug][fit]', {
                opening: { w: openingWidth, h: openingHeight },
                padding: this.portalFitPadding,
                size: { x: size.x, y: size.y, z: size.z },
                scale: clampedScale,
            });
        }

        // Align content inside the opening.
        // Note: splatRoot offsets are scaled-space, so multiply by clampedScale.
        const bottomY = bounds.min.y;
        splatRoot.position.y = -bottomY * clampedScale;

        if (this.portalAnchor === 'bottomLeft') {
            // Keep the *left edge* aligned to the opening's left edge, and bottom to y=0.
            // Opening left edge is at x = -openingWidth/2 (pivot is center-bottom).
            const openingLeftX = this.getPortalOpeningOffsetX() - openingWidth / 2;
            const contentLeftX = bounds.min.x;
            splatRoot.position.x = openingLeftX - contentLeftX * clampedScale;
        } else {
            // Default: center in X
            const centerX = (bounds.min.x + bounds.max.x) / 2;
            splatRoot.position.x = -centerX * clampedScale;
        }
    }

    private setContentStencil(enable: boolean) {
        if (!this.content) return;
        // The room extends *behind* the entrance too. Without this plane its
        // piano is rendered between the observer and the doorway before entry.
        if (this.kind === 'room') {
            this.roomCut.value = enable ? 1.50 : 30;
            this.group.updateMatrixWorld(true);
            this.doorwayPlane.setComponents(0, 0, -1, -.03).applyMatrix4(this.group.matrixWorld);
        }
        this.lastStencilEnabled = enable;
        this.content.traverse((child: any) => {
            if (!child?.isMesh || !child.material) return;

            if (this.kind === 'room' && !this.viewer) {
                child.material.clippingPlanes = enable ? [this.doorwayPlane] : null;
            }
            // Three.js only applies stencil state when stencilWrite is enabled.
            // When enabled, we keep stencil values unchanged while testing for ref=1.
            child.material.stencilWrite = enable;
            if (!enable) {
                // Important: don't leave EqualStencilFunc active when stencilWrite=false.
                // Some runtimes behave inconsistently; Always is the safest.
                child.material.stencilFunc = THREE.AlwaysStencilFunc;
                return;
            }

            child.material.stencilFunc = THREE.EqualStencilFunc;
            child.material.stencilRef = 1;
            child.material.stencilFail = THREE.KeepStencilOp;
            child.material.stencilZFail = THREE.KeepStencilOp;
            child.material.stencilZPass = THREE.KeepStencilOp;
        });
    }

    private maybeDebugLog(context: 'inside' | 'outside') {
        if (!this.debugPortalEnabled) return;
        const now = Date.now();
        if (now - this.lastDebugLogAtMs < 600) return; // throttle
        this.lastDebugLogAtMs = now;

        const viewer = this.viewer;
        console.log('[PortalDebug][pad]', this.portalFitPadding);
        console.log('[PortalDebug]', {
            context,
            isInside: this.isInside,
            cameraLocalZ: this.lastCameraLocalZ,
            preview: this.preview,
            subject: this.kind,
            placed: this.group.visible && !this.preview,
            points: this.viewer?.splatMesh?.getSplatCount(),
            thresholds: { outside: this.outsideThresholdZ, inside: this.insideThresholdZ },
            stencilEnabled: this.lastStencilEnabled,
            opening: {
                w: this.getPortalOpeningWidth(),
                h: this.getPortalOpeningHeight(),
                padding: this.portalFitPadding,
                anchor: this.portalAnchor,
                offsetX: this.getPortalOpeningOffsetX(),
            },
            viewer: viewer
                ? {
                      position: { x: viewer.position.x, y: viewer.position.y, z: viewer.position.z },
                      scale: { x: viewer.scale.x, y: viewer.scale.y, z: viewer.scale.z },
                  }
                : null,
        });
    }

    public debugDump() {
        const viewer = this.viewer;
        const splatMesh = this.content;
        const bounds = viewer?.splatMesh
            ? viewer.splatMesh.computeBoundingBox(true).applyMatrix4(viewer.splatMesh.matrixWorld)
            : splatMesh ? new THREE.Box3().setFromObject(splatMesh) : null;

        return {
            isInside: this.isInside,
            cameraLocalZ: this.lastCameraLocalZ,
            preview: this.preview,
            subject: this.kind,
            placed: this.group.visible && !this.preview,
            points: this.viewer?.splatMesh?.getSplatCount(),
            thresholds: { outside: this.outsideThresholdZ, inside: this.insideThresholdZ },
            stencilEnabled: this.lastStencilEnabled,
            opening: {
                w: this.getPortalOpeningWidth(),
                h: this.getPortalOpeningHeight(),
                padding: this.portalFitPadding,
                anchor: this.portalAnchor,
            },
            viewer: viewer
                ? {
                      position: { x: viewer.position.x, y: viewer.position.y, z: viewer.position.z },
                      scale: { x: viewer.scale.x, y: viewer.scale.y, z: viewer.scale.z },
                  }
                : null,
            splatBounds: bounds
                ? {
                      min: { x: bounds.min.x, y: bounds.min.y, z: bounds.min.z },
                      max: { x: bounds.max.x, y: bounds.max.y, z: bounds.max.z },
                  }
                : null,
        };
    }

    public getSplatMesh() {
        return this.content;
    }
}
