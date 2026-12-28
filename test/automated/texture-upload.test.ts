import assert from 'node:assert/strict';
import test from 'node:test';
import { api, browser, replaceGlobal, webgl, webgpu } from './harness.ts';

const { Texture, Simulation } = api;

test('pixel textures require positive dimensions and a complete RGBA array', () => {
    const data = new Uint8ClampedArray(4);
    for (const width of [0, -1, 0.5, Infinity, NaN]) {
        assert.throws(() => Texture.from({ width, height: 1, data }), /dimensions/);
    }
    for (const length of [3, 5]) {
        assert.throws(
            () => Texture.from({ width: 1, height: 1, data: new Uint8ClampedArray(length) }),
            /RGBA/
        );
    }
});

test('alpha hints override classification and pixel snapshots preserve the supplied view', () => {
    const pixels = new Uint8ClampedArray([1, 2, 3, 0, 4, 5, 6, 255]);
    const source = { width: 1, height: 1, data: pixels.subarray(4) };
    const snapshot = Texture.from(source);
    assert.equal(snapshot.isTransparent(), false);
    assert.equal(Texture.from(source, { alpha: 'blend' }).isTransparent(), true);
    pixels[7] = 0;
    assert.equal(Texture.from(source).isTransparent(), true);
    assert.equal(Texture.from(source, { alpha: 'opaque' }).isTransparent(), false);
    assert.deepEqual(snapshot.getUploadData().source, new Uint8Array([4, 5, 6, 255]));
});

class DecodedImage {
    naturalWidth = 2;
    naturalHeight = 3;
    async decode() {}
}

test('explicit alpha uploads the decoded image directly on both backends and retries failed uploads', async (t) => {
    const { gl, log } = webgl();
    const gpu = webgpu();
    const { canvas } = browser(t, { webgl2: gl, webgpu: gpu.context }, gpu.gpu);
    replaceGlobal(t, 'Image', DecodedImage);
    const webGL = new Simulation(canvas, { backend: 'webgl' }).getBackend();
    const webGPU = new Simulation(canvas, { backend: 'webgpu' }).getBackend();
    await webGL.init(canvas);
    await webGPU.init(canvas);
    const texture = new Texture('image.png', { alpha: 'blend' });
    await texture.getPromise();
    const { source, width, height } = texture.getUploadData();
    assert.ok(source instanceof DecodedImage);
    assert.deepEqual([width, height], [2, 3]);
    assert.equal(texture.isTransparent(), true);

    const fail = () => {
        throw new Error('upload failed');
    };
    const glUpload = t.mock.method(gl, 'texImage2D', fail);
    const gpuUpload = t.mock.method(gpu.device.queue, 'copyExternalImageToTexture', fail);
    assert.throws(() => webGL.getResourceForTexture(texture), /upload failed/);
    assert.throws(() => webGPU.getResourceForTexture(texture), /upload failed/);
    assert.equal(log.args('deleteTexture').length, 1);
    assert.equal(gpu.log.args('destroyTexture').length, 1);
    glUpload.mock.restore();
    gpuUpload.mock.restore();

    for (const backend of [webGL, webGPU]) {
        const resource = backend.getResourceForTexture(texture);
        assert.equal(backend.getResourceForTexture(texture), resource);
    }
    assert.equal(log.args('texImage2D').length, 1);
    assert.equal(log.args('texImage2D')[0][5], source);
    assert.equal(gpu.log.args('writeTexture').length, 0);
    const copies = gpu.log.args('copyExternalImageToTexture');
    assert.equal(copies.length, 1);
    assert.deepEqual(copies[0][0], { source });
    assert.deepEqual(copies[0][2], { width, height });
    assert.equal(
        gpu.log.args('createTexture')[0][0].usage,
        GPUTextureUsage.TEXTURE_BINDING |
            GPUTextureUsage.COPY_DST |
            GPUTextureUsage.RENDER_ATTACHMENT
    );
    texture.dispose();
    assert.equal(log.args('deleteTexture').length, 2);
    assert.equal(gpu.log.args('destroyTexture').length, 2);
});

test('disposal during decode cannot make a URL texture ready again', async (t) => {
    replaceGlobal(t, 'Image', DecodedImage);
    const texture = new Texture('image.png', { alpha: 'opaque' });
    texture.dispose();
    await assert.rejects(texture.getPromise(), /disposed during load/);
    assert.equal(texture.isReady(), false);
    assert.throws(() => texture.getUploadData(), /unavailable/);
});
