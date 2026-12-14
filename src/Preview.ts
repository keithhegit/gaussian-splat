import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

type Subject = 'room' | 'portrait';

/** Flat-screen inspection before requesting an immersive session. */
export class Preview {
    private readonly orbit: OrbitControls;
    private kind?: Subject;
    private piano = false;
    private yaw = 0;
    private pitch = 0;
    private readonly turn = document.querySelector<HTMLButtonElement>('#turn')!;

    constructor(private camera: THREE.PerspectiveCamera, canvas: HTMLCanvasElement) {
        this.orbit = new OrbitControls(camera, canvas);
        this.orbit.enabled = false;
        this.orbit.minDistance = 0.55;
        this.orbit.maxDistance = 6;
        this.orbit.enablePan = false;
        let drag: { id: number, x: number, y: number } | undefined;
        canvas.addEventListener('pointerdown', event => {
            if (this.kind !== 'room' || drag) return;
            canvas.setPointerCapture(event.pointerId);
            drag = { id: event.pointerId, x: event.clientX, y: event.clientY };
        });
        canvas.addEventListener('pointermove', event => {
            if (this.kind !== 'room' || drag?.id !== event.pointerId) return;
            const k = event.pointerType === 'touch' ? .007 : .0045;
            this.yaw -= (event.clientX - drag.x) * k;
            this.pitch = THREE.MathUtils.clamp(this.pitch - (event.clientY - drag.y) * k, -1.35, .83);
            drag.x = event.clientX;
            drag.y = event.clientY;
            this.camera.rotation.set(this.pitch, this.yaw, 0, 'YXZ');
        });
        canvas.addEventListener('lostpointercapture', () => { drag = undefined; });
        this.turn.onclick = () => {
            if (this.kind === 'room') this.piano = !this.piano;
            this.reset();
        };
    }

    public show(kind?: Subject) {
        if (kind === this.kind) return;
        this.kind = kind;
        this.orbit.enabled = kind === 'portrait';
        this.piano = false;
        this.reset();
    }

    private reset() {
        const camera = this.camera;
        camera.fov = this.kind === 'portrait' ? 42 : 70;
        camera.updateProjectionMatrix();
        if (this.kind === 'portrait') {
            camera.position.set(0, .04, this.distance());
            this.orbit.target.set(0, 0, 0);
            this.orbit.update();
            this.turn.textContent = '复位';
        } else if (this.kind === 'room') {
            this.yaw = this.piano ? Math.PI : 0;
            this.pitch = this.piano ? -.18 : -.245;
            camera.position.set(.08, 1.48, this.piano ? -.95 : 1.53);
            camera.rotation.set(this.pitch, this.yaw, 0, 'YXZ');
            this.turn.textContent = this.piano ? '看窗边' : '看钢琴';
        } else {
            camera.position.set(0, 0, 0);
            camera.rotation.set(0, 0, 0);
        }
    }

    private distance() {
        return Math.max(3.31, 2.07 / this.camera.aspect);
    }

    public resize() {
        if (this.kind === 'portrait') {
            this.camera.position.setLength(this.distance());
            this.orbit.update();
        }
    }
}
