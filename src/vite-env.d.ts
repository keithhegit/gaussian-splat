/// <reference types="vite/client" />

declare const __BUILD_ID__: string;

interface ImportMetaEnv {
    readonly VITE_ASSETS_URL: string;
    readonly VITE_SPLAT_URL: string;
    readonly VITE_DOOR_URL: string;
}

interface ImportMeta {
    readonly env: ImportMetaEnv;
}

declare module '@mkkellogg/gaussian-splats-3d' {
    import * as THREE from 'three';
    
    export class KSplatLoader {
        load(
            url: string, 
            onLoad: (object: any) => void, 
            onProgress?: (event: ProgressEvent) => void, 
            onError?: (event: ErrorEvent) => void
        ): void;
    }

    export class SplatLoader {
        load(
            url: string, 
            onLoad: (object: any) => void, 
            onProgress?: (event: ProgressEvent) => void, 
            onError?: (event: ErrorEvent) => void
        ): void;
    }

    export const SceneRevealMode: { Default: number; Instant: number };
    export class DropInViewer extends THREE.Group {
        constructor(options?: any);
        readonly viewer: { runSplatSort(force: boolean, forceSortAll: boolean): Promise<boolean> };
        addSplatScene(path: string, options?: any): Promise<void>;
        getSplatScene(index: number): any;
        splatMesh: (THREE.Mesh & { getSplatCount(): number; computeBoundingBox(applySceneTransforms: boolean): THREE.Box3 }) | null;
        dispose(): Promise<void>;
    }
    
    export class GaussianSplatMesh extends THREE.Mesh {
        constructor();
    }
}
