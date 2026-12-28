import assert from 'node:assert/strict';
import test from 'node:test';
import { api, browser, installClock, webgl, webgpu } from './harness.ts';

const { Simulation, Square, vector2 } = api;

test('failed construction leaves no resize listener or frame rate overlay', (t) => {
    const { canvas, styles, overlays } = browser(t);
    const listen = t.mock.method(globalThis, 'addEventListener');
    assert.throws(() => new Simulation(canvas, { showFrameRate: true }), /not available/);
    assert.equal(listen.mock.callCount(), 0);
    assert.equal(styles.length, 0);
    assert.equal(overlays.length, 0);
});

test('dispose releases the scene, frames, listeners, overlay and WebGL buffers once', async (t) => {
    const clock = installClock(t);
    const { gl, log } = webgl();
    const { canvas, styles, overlays } = browser(t, { webgl2: gl });
    const remove = t.mock.method(globalThis, 'removeEventListener');
    const sim = new Simulation(canvas, { backend: 'webgl', showFrameRate: true });
    const square = new Square(vector2(), 2, 2);
    sim.add(square);
    const click = t.mock.fn();
    const options = { capture: true };
    sim.on('click', click, options);
    options.capture = false;
    canvas.dispatchEvent(new Event('click'));
    await sim.start();
    await clock.step();
    assert.equal(clock.pending(), 1);
    log.clear();
    sim.dispose();
    sim.dispose();
    assert.equal(clock.pending(), 0);
    assert.equal(remove.mock.callCount(), 1);
    assert.equal(remove.mock.calls[0].arguments[0], 'resize');
    canvas.dispatchEvent(new Event('click'));
    assert.equal(click.mock.callCount(), 1);
    assert.equal(styles.length, 0);
    assert.equal(overlays.length, 0);
    assert.equal(sim.canvasRef, null);
    assert.equal(square.isOnCanvas(), false);
    assert.deepEqual(sim.getScene(), []);
    assert.equal(log.args('deleteBuffer').length, 2);
    assert.equal(sim.getBackend().isInitialized(), false);
    assert.throws(() => sim.add(square), /disposed/);
    assert.throws(() => sim.on('click', click), /disposed/);
    assert.throws(() => sim.onResize(() => {}), /disposed/);
});

test('a pending device request cannot reclaim the canvas after disposal', async (t) => {
    const { gpu, context, device, log } = webgpu();
    const { canvas } = browser(t, { webgpu: context }, gpu);
    const sim = new Simulation(canvas);
    let resolveDevice!: (device: GPUDevice) => void;
    const pending = new Promise<GPUDevice>((resolve) => {
        resolveDevice = resolve;
    });
    const requestDevice = t.mock.fn(() => pending);
    gpu.requestAdapter = async () => ({ requestDevice });
    const backend = sim.getBackend();
    const init = backend.init(canvas);
    await Promise.resolve();
    assert.equal(requestDevice.mock.callCount(), 1);
    assert.equal(backend.isInitialized(), false);
    sim.dispose();
    resolveDevice(device);
    await init;
    assert.equal(log.args('destroyDevice').length, 1);
    assert.equal(log.args('configure').length, 0);
    assert.equal(log.args('unconfigure').length, 0);
    assert.equal(backend.isInitialized(), false);
});

test('WebGPU releases replaced attachments on resize and current attachments on disposal', async (t) => {
    const { gpu, context, log } = webgpu();
    const { canvas } = browser(t, { webgpu: context }, gpu);
    const sim = new Simulation(canvas);
    const backend = sim.getBackend();
    await backend.init(canvas);
    backend.renderStart(canvas);
    backend.updateTextures(vector2(100, 100));
    assert.equal(log.args('destroyTexture').length, 2);
    sim.dispose();
    sim.dispose();
    assert.equal(log.args('destroyTexture').length, 4);
    assert.equal(log.args('unconfigure').length, 1);
    assert.equal(log.args('destroyDevice').length, 1);
    assert.equal(backend.isInitialized(), false);
});
