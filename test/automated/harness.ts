import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { ArrayTypes } from '../../dist/index.js';

// The default shaders read browser constants when the entry point is imported.
const glConstants = {
    ARRAY_BUFFER: 0x8892,
    ELEMENT_ARRAY_BUFFER: 0x8893,
    DYNAMIC_DRAW: 0x88e8,
    COLOR_BUFFER_BIT: 0x4000,
    DEPTH_BUFFER_BIT: 0x100,
    VERTEX_SHADER: 0x8b31,
    FRAGMENT_SHADER: 0x8b30,
    COMPILE_STATUS: 0x8b81,
    LINK_STATUS: 0x8b82,
    DEPTH_TEST: 0x0b71,
    BLEND: 0x0be2,
    LESS: 0x0201,
    SRC_ALPHA: 0x0302,
    ONE_MINUS_SRC_ALPHA: 0x0303,
    LINE_STRIP: 3,
    TRIANGLES: 4,
    TRIANGLE_STRIP: 5,
    FLOAT: 0x1406,
    UNSIGNED_INT: 0x1405
};
Object.assign(globalThis, {
    WebGL2RenderingContext: glConstants,
    GPUBufferUsage: { COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128 },
    GPUShaderStage: { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 },
    GPUTextureUsage: { COPY_DST: 2, TEXTURE_BINDING: 4, RENDER_ATTACHMENT: 16 }
});

export const api = await import('../../dist/index.js');

export function near(actual: ArrayLike<number>, expected: ArrayLike<number>, tolerance = 1e-5) {
    assert.equal(actual.length, expected.length);
    for (let i = 0; i < expected.length; i++) {
        assert.ok(
            Math.abs(actual[i] - expected[i]) <= tolerance,
            `component ${i}: expected ${expected[i]}, received ${actual[i]}`
        );
    }
}

export function installClock(t: TestContext) {
    let now = 1000;
    let nextId = 0;
    const queued = new Map<number, FrameRequestCallback>();
    const requestAnimationFrame = (callback: FrameRequestCallback) => {
        queued.set(++nextId, callback);
        return nextId;
    };
    t.mock.method(Date, 'now', () => now);
    replaceGlobal(t, 'requestAnimationFrame', requestAnimationFrame);
    replaceGlobal(t, 'window', {
        requestAnimationFrame,
        cancelAnimationFrame: (id: number) => queued.delete(id)
    });
    return {
        pending: () => queued.size,
        async step(ms = 16) {
            now += ms;
            const callbacks = [...queued.values()];
            queued.clear();
            for (const callback of callbacks) await callback(now);
        },
        async drain(ms = 16) {
            for (let i = 0; queued.size && i < 100; i++) await this.step(ms);
            assert.equal(queued.size, 0, 'animation did not finish within 100 frames');
        }
    };
}

export function replaceGlobal(t: TestContext, name: string, value: unknown) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
    t.after(() => {
        if (previous) Object.defineProperty(globalThis, name, previous);
        else Reflect.deleteProperty(globalThis, name);
    });
}

export function browser(
    t: TestContext,
    contexts: { webgl2?: WebGL2RenderingContext; webgpu?: object } = {},
    gpu?: object
) {
    class Canvas extends EventTarget {
        width = 320;
        height = 200;
        clientWidth = 320;
        clientHeight = 200;
        parentElement: { clientWidth: number; clientHeight: number } | null = {
            clientWidth: 120,
            clientHeight: 80
        };
        style = {};

        getContext(type: keyof typeof contexts) {
            return contexts[type] ?? null;
        }
    }
    const canvas = new Canvas();
    const events = new EventTarget();
    type Element = { classList: Set<string>; innerHTML: string };
    const styles: Element[] = [];
    const overlays: Element[] = [];
    replaceGlobal(t, 'HTMLCanvasElement', Canvas);
    replaceGlobal(t, 'navigator', gpu ? { gpu } : {});
    replaceGlobal(t, 'devicePixelRatio', 2);
    replaceGlobal(t, 'addEventListener', events.addEventListener.bind(events));
    replaceGlobal(t, 'removeEventListener', events.removeEventListener.bind(events));
    replaceGlobal(t, 'document', {
        getElementById: (id: string) => (id === 'canvas' ? canvas : null),
        createElement: () => ({
            classList: new Set<string>(),
            innerHTML: '',
            remove() {
                for (const elements of [styles, overlays]) {
                    const index = elements.indexOf(this);
                    if (index >= 0) elements.splice(index, 1);
                }
            }
        }),
        head: { appendChild: (element: Element) => styles.push(element) },
        body: { appendChild: (element: Element) => overlays.push(element) }
    });
    return { canvas: canvas as unknown as HTMLCanvasElement, Canvas, events, styles, overlays };
}

function record<Calls extends Record<keyof Calls, unknown[]>>() {
    const calls = new Map<string, unknown[][]>();
    return {
        add<Args extends unknown[], Result = void>(
            name: string,
            implementation?: (...args: Args) => Result
        ) {
            return (...args: Args) => {
                const previous = calls.get(name) ?? [];
                previous.push(args);
                calls.set(name, previous);
                return implementation?.(...args);
            };
        },
        args<Name extends string>(name: Name) {
            return (calls.get(name) ?? []) as (Name extends keyof Calls
                ? Calls[Name]
                : unknown[])[];
        },
        clear: () => calls.clear()
    };
}

export function webgl() {
    const log = record<{
        bufferSubData: [target: number, offset: number, data: ArrayTypes];
    }>();
    const gl: typeof glConstants & Record<string, unknown> = { ...glConstants };
    for (const method of [
        'attachShader',
        'blendFuncSeparate',
        'clear',
        'clearColor',
        'clearDepth',
        'compileShader',
        'deleteBuffer',
        'deleteTexture',
        'deleteShader',
        'depthFunc',
        'enable',
        'enableVertexAttribArray',
        'linkProgram',
        'shaderSource',
        'uniform1f',
        'depthMask',
        'activeTexture',
        'bindTexture',
        'texImage2D',
        'texParameteri',
        'uniform1i',
        'uniformMatrix4fv',
        'useProgram',
        'vertexAttribDivisor',
        'vertexAttribPointer',
        'viewport'
    ])
        gl[method] = log.add(method);
    const boundBuffers = new Map<number, object | null>();
    const bufferSizes = new Map<object, number>();
    gl.bindBuffer = log.add('bindBuffer', (target: number, buffer: object | null) =>
        boundBuffers.set(target, buffer)
    );
    gl.bufferData = log.add('bufferData', (target: number, size: number) => {
        const buffer = boundBuffers.get(target);
        assert.ok(buffer, 'WebGL allocation requires a bound buffer');
        bufferSizes.set(buffer, size);
    });
    gl.bufferSubData = (target: number, offset: number, data: ArrayTypes) => {
        const buffer = boundBuffers.get(target);
        assert.ok(buffer);
        const size = bufferSizes.get(buffer);
        assert.notEqual(size, undefined);
        assert.ok(
            offset >= 0 && offset + data.byteLength <= (size ?? -1),
            'WebGL write exceeds capacity'
        );
        log.add('bufferSubData')(target, offset, data.slice());
    };
    gl.drawElementsInstanced = log.add(
        'drawElementsInstanced',
        (_mode: number, count: number, type: number, offset: number) => {
            const buffer = boundBuffers.get(gl.ELEMENT_ARRAY_BUFFER);
            assert.ok(buffer);
            const size = bufferSizes.get(buffer);
            const indexSize = Uint32Array.BYTES_PER_ELEMENT;
            assert.equal(type, gl.UNSIGNED_INT);
            assert.equal(offset % indexSize, 0);
            assert.ok(
                offset + count * indexSize <= (size ?? -1),
                'WebGL draw exceeds index buffer capacity'
            );
        }
    );
    for (const method of ['createBuffer', 'createProgram', 'createShader', 'createTexture']) {
        gl[method] = log.add(method, () => ({}));
    }
    gl.getShaderParameter = log.add('getShaderParameter', () => true);
    gl.getProgramParameter = log.add('getProgramParameter', () => true);
    gl.getShaderInfoLog = () => 'invalid shader source';
    gl.getAttribLocation = (_program: WebGLProgram, name: string) =>
        ['position', 'color', 'uv', 'drawingInstance', 'instanceMatrix'].indexOf(name);
    gl.getUniformLocation = (_program: WebGLProgram, name: string) => name;
    return { gl: gl as unknown as WebGL2RenderingContext, log };
}

export function webgpu() {
    const log = record<{
        writeBuffer: [buffer: GPUBufferDescriptor, offset: number, bytes: ArrayBuffer];
        createRenderPipeline: [descriptor: GPURenderPipelineDescriptor];
        createBindGroup: [descriptor: GPUBindGroupDescriptor];
        createTexture: [descriptor: GPUTextureDescriptor];
        beginRenderPass: [descriptor: GPURenderPassDescriptor];
    }>();
    const resource = (descriptor: object) => ({ ...descriptor });
    const texture = <Descriptor extends { format: GPUTextureFormat }>(descriptor: Descriptor) => ({
        ...descriptor,
        createView: log.add('createView', () => ({ texture: descriptor })),
        destroy: log.add('destroyTexture')
    });
    const pass: Record<string, unknown> = {};
    for (const method of [
        'setPipeline',
        'setVertexBuffer',
        'setIndexBuffer',
        'setBindGroup',
        'drawIndexed',
        'end'
    ])
        pass[method] = log.add(method);
    const device = {
        queue: {
            writeBuffer: (
                buffer: GPUBufferDescriptor,
                offset: number,
                data: ArrayBuffer,
                byteOffset: number,
                byteLength: number
            ) => {
                assert.ok(
                    offset + byteLength <= buffer.size,
                    'WebGPU buffer write exceeds capacity'
                );
                log.add('writeBuffer')(
                    buffer,
                    offset,
                    data.slice(byteOffset, byteOffset + byteLength)
                );
            },
            writeTexture: log.add('writeTexture'),
            copyExternalImageToTexture: log.add('copyExternalImageToTexture'),
            submit: log.add('submit')
        },
        createBuffer: log.add('createBuffer', (descriptor: GPUBufferDescriptor) => ({
            ...descriptor,
            destroy: log.add('destroyBuffer')
        })),
        createSampler: log.add('createSampler', resource),
        createTexture: log.add('createTexture', texture),
        createShaderModule: log.add('createShaderModule', resource),
        createBindGroupLayout: log.add('createBindGroupLayout', resource),
        createPipelineLayout: log.add('createPipelineLayout', resource),
        createBindGroup: log.add('createBindGroup', resource),
        createRenderPipeline: log.add('createRenderPipeline', resource),
        createCommandEncoder: log.add('createCommandEncoder', () => ({
            beginRenderPass: log.add('beginRenderPass', () => pass),
            finish: log.add('finish', () => ({ commandBuffer: true }))
        })),
        destroy: log.add('destroyDevice')
    };
    const canvasTexture = texture({ format: 'bgra8unorm' });
    const context = {
        configure: log.add('configure'),
        unconfigure: log.add('unconfigure'),
        getCurrentTexture: () => canvasTexture
    };
    const gpu: {
        getPreferredCanvasFormat: () => GPUTextureFormat;
        requestAdapter: () => Promise<{ requestDevice: () => Promise<GPUDevice> } | null>;
    } = {
        getPreferredCanvasFormat: () => canvasTexture.format,
        requestAdapter: async () => ({ requestDevice: async () => device as unknown as GPUDevice })
    };
    return { device: device as unknown as GPUDevice, context, gpu, log };
}
