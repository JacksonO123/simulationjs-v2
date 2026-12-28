import assert from 'node:assert/strict';
import test from 'node:test';
import { api, browser, webgl, webgpu } from './harness.ts';
import { WebGLMemoBuffer } from '../../dist/buffers/webgl.js';
import { WebGPUMemoBuffer } from '../../dist/buffers/webgpu.js';

const { Instance, Square, vector2, matrix4 } = api;

for (const backend of ['webgl', 'webgpu']) {
    test(
        backend + ' uploads only changed instance matrices and restores reallocated storage',
        () => {
            const gl = webgl();
            const gpu = webgpu();
            const buffer =
                backend === 'webgl'
                    ? new WebGLMemoBuffer(gl.gl, gl.gl.ARRAY_BUFFER, gl.gl.DYNAMIC_DRAW, 64)
                    : new WebGPUMemoBuffer(gpu.device, GPUBufferUsage.STORAGE, 64);
            const copies = new Instance(new Square(vector2(), 1, 1), 4);
            copies.setInstanceGpuBuffer(buffer);
            function upload() {
                gl.log.clear();
                gpu.log.clear();
                copies.uploadInstanceMatrices(buffer);
                const writes =
                    backend === 'webgl'
                        ? gl.log.args('bufferSubData')
                        : gpu.log.args('writeBuffer');
                return writes.map(([, offset, data]) => [offset, data.byteLength]);
            }
            assert.deepEqual(upload(), [[0, 256]]);
            const raw = copies.getInstanceBuffer();
            assert.deepEqual(upload(), []);
            const transform = matrix4();
            transform[12] = 7;
            copies.setInstance(2, transform);
            assert.deepEqual(upload(), [[128, 64]]);
            copies.setInstance(2, transform);
            assert.deepEqual(upload(), []);
            raw[16 + 12] = 9;
            assert.deepEqual(upload(), [[64, 64]]);
            raw[12] = 11;
            copies.setInstanceCount(4, true);
            assert.deepEqual(upload(), [[0, 64]]);
            raw[12] = 14;
            assert.deepEqual(upload(), []);
            copies.setInstanceCount(0);
            assert.deepEqual(upload(), []);
            copies.setInstanceCount(2);
            assert.deepEqual(upload(), [[0, 128]]);
            buffer.allocBuffer();
            assert.deepEqual(upload(), [[0, 128]]);
            copies.setInstanceCount(33);
            assert.deepEqual(upload(), [[0, 33 * 64]]);
            assert.deepEqual(upload(), []);
        }
    );
}

test('WebGL replaces instance buffers when switching contexts or coming from WebGPU', (t) => {
    const a = webgl();
    const b = webgl();
    const gpu = webgpu();
    const copies = new Instance(new Square(vector2(), 1, 1), 2);
    const previous = new WebGPUMemoBuffer(gpu.device, GPUBufferUsage.STORAGE, 128);
    copies.setInstanceGpuBuffer(previous);
    copies.uploadInstanceMatrices(previous);
    for (const { gl, log } of [a, b]) {
        const { canvas } = browser(t, { webgl2: gl });
        const simulation = new api.Simulation(canvas, { backend: 'webgl' });
        simulation.add(copies);
        api.defaultWebGLShader.init(gl);
        api.defaultWebGLShader.writeUniformBuffers(copies, gl);
        api.defaultWebGLShader.writeUniformBuffers(copies, gl);
        assert.deepEqual(
            log.args('bufferSubData').map(([, offset, data]) => [offset, data.byteLength]),
            [[0, 128]]
        );
    }
    assert.equal(gpu.log.args('destroyBuffer').length, 1);
    assert.equal(a.log.args('deleteBuffer').length, 1);
});

test('invalid counts and indices leave the instance buffer intact', () => {
    const copies = new Instance(new Square(vector2(), 1, 1), 2);
    const before = copies.getInstanceBuffer().slice();
    for (const value of [NaN, Infinity, 0.5]) {
        assert.throws(() => copies.setInstanceCount(value), /integer/);
        copies.setInstance(value, matrix4());
    }
    assert.deepEqual(copies.getInstanceBuffer(), before);
    assert.equal(copies.getInstanceCount(), 2);
});
