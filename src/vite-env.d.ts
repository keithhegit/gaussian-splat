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

    export class DropInViewer extends THREE.Group {
        constructor(options?: any);
        addSplatScene(path: string, options?: any): Promise<void>;
        getSplatScene(index: number): any;
        splatMesh: THREE.Mesh | null;
        dispose(): Promise<void>;
    }

    /** Values from gaussian-splats-3d `SceneFormat` (0.4.7). */
    export const SceneFormat: {
        readonly Splat: 0;
        readonly KSplat: 1;
        readonly Ply: 2;
        readonly Spz: 3;
    };
    
    export class GaussianSplatMesh extends THREE.Mesh {
        constructor();
    }
}
