/// <reference types="@webgpu/types" />

import {
    Camera,
    Cube,
    Instance,
    Simulation,
    Square,
    color,
    defaultWebGLShader,
    defaultWebGPUShader,
    matrix4,
    vector2,
    vector3,
    type BackendType,
    type Mat4,
    type SimJSWebGPUShader
} from 'simulationjsv2';

// Compile against the published declarations using the package's public entry point.
declare const canvas: HTMLCanvasElement;
const selectedBackend: BackendType = 'webgpu';
const camera = new Camera(vector3(0, 0, 5));
const simulation = new Simulation(canvas, { camera, backend: selectedBackend });
const square = new Square(vector2(), 12, 10, color(255));
const cube = new Cube(vector3(), 2, 2, 2);
const copies = new Instance(cube, 2);
const model: Mat4 = matrix4();
copies.setInstance(0, model);
simulation.add(square, 'square');
simulation.add(copies);
simulation.on('pointerdown', function (event) {
    const source: HTMLCanvasElement = this;
    square.move(vector3(event.clientX - source.width, event.clientY));
});
const animation: Promise<void> = cube.rotate(vector3(0, Math.PI, 0), 0.5);
const device: GPUDevice = simulation.getBackend().as('webgpu').getDeviceOrError();
const context: WebGL2RenderingContext = simulation.getBackend().as('webgl').getContextOrError();
const gpuShader: SimJSWebGPUShader = defaultWebGPUShader.as('webgpu');
const glShader: typeof defaultWebGLShader = defaultWebGLShader.as('webgl');
void [animation, device, context, gpuShader, glShader];

// @ts-expect-error A backend must be one of the supported graphics APIs.
new Simulation(canvas, { backend: 'canvas2d' });
// @ts-expect-error A square requires a two-dimensional position.
new Square(vector3(), 12, 10);
// @ts-expect-error Instance transforms are matrices, not vectors.
copies.setInstance(1, vector3());
// @ts-expect-error The event name must be supported by an HTML element.
simulation.on('unknown-event', () => {});
