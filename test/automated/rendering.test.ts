import assert from 'node:assert/strict';
import test from 'node:test';
import { api, browser, installClock, near, webgl, webgpu } from './harness.ts';
import { WebGLMemoBuffer } from '../../dist/buffers/webgl.js';
import { WebGPUMemoBuffer } from '../../dist/buffers/webgpu.js';

const {
    Simulation,
    Cube,
    Square,
    Circle,
    Instance,
    EmptyElement,
    SimJSWebGLShader,
    SimJSWebGPUShader,
    defaultVertexBufferWriter,
    color,
    vector2,
    vector3,
    mat4
} = api;

test('WebGL buffers allocate lazily, reuse capacity, honor byte offsets and release storage', () => {
    const { gl, log } = webgl();
    const buffer = new WebGLMemoBuffer(gl, gl.ARRAY_BUFFER, gl.DYNAMIC_DRAW, 16);
    assert.equal(buffer.getGeneration(), 0);
    const initial = buffer.getBuffer();
    assert.deepEqual(log.args('bufferData'), [[gl.ARRAY_BUFFER, 16, gl.DYNAMIC_DRAW]]);
    buffer.ensureCapacity(8);
    assert.equal(buffer.getBuffer(), initial);
    const data = new Float32Array([1, 2]);
    buffer.write(data, 12);
    assert.deepEqual(log.args('bufferSubData'), [[gl.ARRAY_BUFFER, 12, data]]);
    assert.deepEqual(log.args('deleteBuffer'), [[initial]]);
    assert.equal(buffer.getGeneration(), 2);
    const grown = buffer.getBuffer();
    buffer.destroy();
    buffer.destroy();
    assert.deepEqual(log.args('deleteBuffer'), [[initial], [grown]]);
    assert.equal(buffer.as('webgl'), buffer);
    assert.throws(() => buffer.as('webgpu'), /Incompatible memo buffer cast/);
});

test('WebGPU buffers grow by capacity and upload only the specified typed-array view', () => {
    const { device, log } = webgpu();
    // @ts-expect-error Exercise validation for JavaScript callers.
    assert.throws(() => new WebGPUMemoBuffer(null, 8, 0), /Device is null/);
    const buffer = new WebGPUMemoBuffer(device, 8, 4);
    const initial = buffer.getBuffer();
    buffer.ensureCapacity(17);
    const allocated = buffer.getBuffer();
    assert.ok(allocated.size >= 17);
    assert.equal(allocated.usage, 8);
    assert.notEqual(allocated, initial);
    assert.equal(buffer.getGeneration(), 2);
    const view = new Uint32Array([99, 12, 13, 77]).subarray(1, 3);
    buffer.write(view, 4);
    const [[uploaded, offset, bytes]] = log.args('writeBuffer');
    assert.equal(uploaded, allocated);
    assert.equal(offset, 4);
    assert.deepEqual([...new Uint32Array(bytes)], [12, 13]);
    buffer.destroy();
    buffer.destroy();
    assert.equal(log.args('destroyBuffer').length, 2);
    assert.notEqual(buffer.getBuffer(), allocated);
});

type ShaderLayout = {
    attributeLocations: [{ position: number }, { color: number }];
    uniformLocations: [{ objectAlpha: number }];
};
type GLUniformWriter = ConstructorParameters<typeof SimJSWebGLShader<ShaderLayout>>[3];

function makeWebGLShader(writer: GLUniformWriter = (): void => {}) {
    return new SimJSWebGLShader<ShaderLayout>(
        'vertex source',
        'fragment source',
        [],
        writer,
        defaultVertexBufferWriter,
        () => ({
            attributeLocations: [{ position: 3 }, { color: 4 }],
            uniformLocations: [{ objectAlpha: 1 }]
        })
    );
}

test('WebGL shaders compile, link and resolve vertex attributes with byte offsets', () => {
    const { gl, log } = webgl();
    const uniformCalls: Parameters<GLUniformWriter>[] = [];
    const shader = makeWebGLShader((...args) => uniformCalls.push(args));
    assert.throws(() => shader.getShaderProgram(), /not initialized/);
    shader.init(gl);
    assert.deepEqual(
        log.args('shaderSource').map(([, code]) => code),
        ['vertex source', 'fragment source']
    );
    assert.equal(log.args('linkProgram').length, 1);
    assert.equal(shader.getBufferLength(), 7);
    const buffer = new WebGLMemoBuffer(gl, gl.ARRAY_BUFFER, gl.DYNAMIC_DRAW, 100);
    shader.setupVertexAttributes(buffer, 32);
    assert.deepEqual(log.args('vertexAttribPointer'), [
        [0, 3, gl.FLOAT, false, 28, 32],
        [1, 4, gl.FLOAT, false, 28, 44]
    ]);
    const cube = new Cube(vector3(), 1, 1, 1);
    shader.writeUniformBuffers(cube);
    assert.deepEqual(uniformCalls[0], [shader.getShaderProgramInfo(), gl, cube, []]);
    assert.throws(() => shader.as('webgpu'), /Incompatible shader cast/);
});

test('WebGL shader setup reports compilation and linking errors', () => {
    const { gl, log } = webgl();
    gl.getShaderParameter = () => false;
    assert.throws(() => makeWebGLShader().init(gl), /invalid shader source/);
    assert.equal(log.args('deleteShader').length, 1);
    assert.equal(log.args('linkProgram').length, 0);
    gl.getShaderParameter = () => true;
    gl.getProgramParameter = () => false;
    assert.throws(() => makeWebGLShader().init(gl), /Error initializing shader program/);
});

test('WebGL frame draws opaque children first, uses byte offsets and resumes after stop', async (t) => {
    const clock = installClock(t);
    const { gl, log } = webgl();
    const { canvas, overlays, styles } = browser(t, { webgl2: gl });
    const sim = new Simulation(canvas, { backend: 'webgl', showFrameRate: true });
    const backend = sim.getBackend().as('webgl');
    assert.equal(backend.isInitialized(), false);
    assert.throws(() => backend.getContextOrError(), /not initialized/);
    const root = new EmptyElement();
    const opaque = new Cube(vector3(0, 0, -5), 1, 1, 1);
    root.add(opaque);
    const transparent = new Circle(vector2(10, -10), 4, color(0, 0, 255, 0.5), 8);
    const geometry = new Square(vector2(), 4, 4);
    const instances = new Instance(geometry, 2);
    instances.setInstance(0, api.matrix4());
    instances.setInstance(1, mat4.translation(vector3(8)));
    sim.add(instances);
    sim.add(root);
    sim.add(transparent);
    const custom = makeWebGLShader();
    opaque.setShader(custom);
    sim.setBackground(color(0, 255, 0, 0.5));
    await sim.start();
    assert.equal(backend.getContextOrError(), gl);
    assert.equal(log.args('linkProgram').length, 3);
    assert.equal(styles.length, 1);
    assert.ok(overlays[0].classList.has('simjs-frame-rate'));
    await clock.step();
    assert.deepEqual(log.args('drawElementsInstanced'), [
        [gl.TRIANGLES, 36, gl.UNSIGNED_INT, 0, 1],
        [gl.TRIANGLE_STRIP, 4, gl.UNSIGNED_INT, 144, 2],
        [gl.TRIANGLE_STRIP, 8, gl.UNSIGNED_INT, 160, 1]
    ]);
    assert.deepEqual(log.args('vertexAttribDivisor'), [
        [4, 1],
        [5, 1],
        [6, 1],
        [7, 1]
    ]);
    assert.deepEqual(log.args('clearColor').at(-1), [0, 1, 0, 0.5]);
    assert.ok(
        log
            .args('vertexAttribPointer')
            .some(
                ([loc, , , , , offset]) =>
                    loc === 0 && offset === 8 * (3 + 4) * Float32Array.BYTES_PER_ELEMENT
            )
    );
    sim.stop();
    assert.equal(clock.pending(), 0);
    await clock.step();
    assert.equal(log.args('drawElementsInstanced').length, 3);
    await sim.start();
    sim.setCanvasSize(210, 100);
    await clock.step();
    assert.equal(log.args('drawElementsInstanced').length, 6);
    assert.deepEqual(log.args('viewport').at(-1), [0, 0, 420, 200]);
    assert.equal(sim.getCamera().getAspectRatio(), 2.1);
    assert.equal(clock.pending(), 1);
});

test('WebGPU shaders expose a packed vertex layout and lazily compile modules', (t) => {
    const { device, context, gpu, log } = webgpu();
    const { canvas } = browser(t, { webgpu: context }, gpu);
    const sim = new Simulation(canvas);
    const uniforms: Parameters<ConstructorParameters<typeof SimJSWebGPUShader>[4]>[] = [];
    const bindings: Parameters<ConstructorParameters<typeof SimJSWebGPUShader>[5]>[] = [];
    const group = { label: 'group' } as GPUBindGroup;
    const shader = new SimJSWebGPUShader(
        'shader code',
        [],
        [
            { format: 'float32x3', size: 12 },
            { format: 'float32x2', size: 8 }
        ],
        [{ usage: 64, defaultSize: 16 }],
        (...args) => uniforms.push(args),
        (...args) => {
            bindings.push(args);
            return [group];
        },
        defaultVertexBufferWriter,
        'vert',
        'frag'
    );
    assert.throws(() => shader.getModule(), /not initialized/);
    shader.init(device);
    assert.equal(shader.getBufferLength(), 5);
    assert.deepEqual(shader.getVertexBuffers(), {
        arrayStride: 20,
        attributes: [
            { shaderLocation: 0, offset: 0, format: 'float32x3' },
            { shaderLocation: 1, offset: 12, format: 'float32x2' }
        ]
    });
    assert.equal(shader.getVertexMain(), 'vert');
    assert.equal(shader.getFragmentMain(), 'frag');
    assert.equal(shader.getModule(), shader.getModule());
    assert.deepEqual(log.args('createShaderModule'), [[{ code: 'shader code' }]]);
    const cube = new Cube(vector3(), 2, 2, 2);
    shader.writeUniformBuffers(cube);
    assert.equal(uniforms[0][0], device);
    assert.equal(uniforms[0][1], cube);
    assert.equal(uniforms[0][2].length, 1);
    assert.deepEqual(shader.getBindGroups(sim, device, cube), [group]);
    assert.deepEqual(bindings[0], [sim, device, cube, uniforms[0][2]]);
});

test('WebGPU initializes, renders indexed instances, reuses uploads and refreshes changed uniforms', async (t) => {
    const clock = installClock(t);
    const { device, gpu, context, log } = webgpu();
    const { canvas } = browser(t, { webgpu: context }, gpu);
    const sim = new Simulation(canvas);
    const backend = sim.getBackend().as('webgpu');
    assert.throws(() => backend.getDeviceOrError(), /not initialized/);
    const square = new Square(vector2(10, -20), 12, 8, color(255));
    const mesh = new Cube(vector3(0, 0, -10), 2, 4, 6);
    const copies = new Instance(mesh, 2);
    copies.setInstance(0, api.matrix4());
    copies.setInstance(1, mat4.translation(vector3(2)));
    sim.add(copies);
    sim.add(square);
    await sim.start();
    near(sim.getCamera().getScreenSize(), [640, 400]);
    assert.equal(backend.getDeviceOrError(), device);
    assert.deepEqual(log.args('configure'), [
        [{ device, format: 'bgra8unorm', alphaMode: 'opaque' }]
    ]);
    await clock.step();
    assert.equal(log.args('destroyTexture').length, 0);
    assert.deepEqual(log.args('drawIndexed'), [
        [4, 1],
        [36, 2]
    ]);
    assert.deepEqual(
        log.args('setIndexBuffer').map(([, ...args]) => args),
        [
            ['uint32', 0, 16],
            ['uint32', 16, 144]
        ]
    );
    const pipelines = log.args('createRenderPipeline').map(([descriptor]) => descriptor);
    assert.deepEqual(
        pipelines.map(({ primitive }) => primitive?.topology),
        ['triangle-strip', 'triangle-list']
    );
    assert.equal(pipelines[0].primitive?.stripIndexFormat, 'uint32');
    assert.ok(pipelines.every(({ depthStencil }) => depthStencil?.depthWriteEnabled));
    assert.equal(log.args('createBindGroup').length, 2);
    assert.equal(log.args('submit').length, 1);
    const uploads = (usage: GPUBufferUsageFlags) =>
        log.args('writeBuffer').filter(([buffer]) => buffer.usage & usage);
    assert.deepEqual(
        log.args('setVertexBuffer').map(([slot, , offset, size]) => [slot, offset, size]),
        [
            [0, 0, 160],
            [0, 160, 320]
        ]
    );
    const vertices = uploads(GPUBufferUsage.VERTEX);
    near(new Float32Array(vertices[0][2]).subarray(0, 10), [-6, 4, 0, 1, 0, 0, 1, 0, 0, 0]);
    near(new Float32Array(vertices[1][2]).subarray(0, 10), [-1, -2, 3, 0, 0, 0, 1, 0, 1, 1]);
    const [[, indexOffset, indexData]] = uploads(GPUBufferUsage.INDEX);
    assert.equal(indexOffset, 0);
    assert.equal(new Set(new Uint32Array(indexData)).size, 4);
    const [[, , instanceData]] = uploads(GPUBufferUsage.STORAGE);
    near(new Float32Array(instanceData).subarray(28, 32), [2, 0, 0, 1]);

    log.clear();
    await clock.step();
    assert.equal(uploads(GPUBufferUsage.STORAGE).length, 0);
    assert.equal(uploads(GPUBufferUsage.VERTEX).length, 0);
    assert.equal(uploads(GPUBufferUsage.INDEX).length, 0);
    assert.equal(uploads(GPUBufferUsage.UNIFORM).length, 0);
    assert.equal(log.args('createRenderPipeline').length, 0);
    assert.equal(log.args('createBindGroup').length, 0);

    log.clear();
    await square.fade(0.5);
    await square.fill(color(0, 255));
    await square.setWidth(16);
    sim.setBackground(color(255, 0, 0));
    sim.setCanvasSize(320, 240);
    await clock.step();
    // The shader's uniform struct contains two 4x4 float matrices before alpha.
    const alphaByteOffset = 2 * 16 * Float32Array.BYTES_PER_ELEMENT;
    const alphaWrites = uploads(GPUBufferUsage.UNIFORM).filter(
        ([, offset]) => offset === alphaByteOffset
    );
    assert.equal(alphaWrites.length, 1);
    const [[, , alpha]] = alphaWrites;
    near(new Float32Array(alpha), [0.5]);
    const colorWrites = uploads(GPUBufferUsage.VERTEX);
    assert.deepEqual(log.args('drawIndexed'), [
        [36, 2],
        [4, 1]
    ]);
    assert.deepEqual(
        colorWrites.map(([, offset, bytes]) => [offset, bytes.byteLength]),
        [
            [0, 320],
            [320, 160]
        ]
    );
    near(new Float32Array(colorWrites[1][2]).subarray(0, 7), [-8, 4, 0, 0, 1, 0, 1]);
    assert.equal(log.args('createRenderPipeline')[0][0].depthStencil?.depthWriteEnabled, false);
    assert.deepEqual(
        log
            .args('createTexture')
            .map(([{ size, format, sampleCount }]) => [size, format, sampleCount]),
        [
            [[640, 480], 'bgra8unorm', 4],
            [[640, 480], 'depth24plus', 4]
        ]
    );
    assert.deepEqual(
        Array.from(log.args('beginRenderPass')[0][0].colorAttachments)[0]?.clearValue,
        {
            r: 1,
            g: 0,
            b: 0,
            a: 1
        }
    );
    // Growing an instance batch after drawing must replace the bound GPU buffer
    // and retain transforms that were already visible.
    log.clear();
    copies.setInstanceCount(33);
    await clock.step();
    const [[replacement, , matrices]] = uploads(GPUBufferUsage.STORAGE);
    near(new Float32Array(matrices).subarray(28, 32), [2, 0, 0, 1]);
    const [[bindGroup]] = log.args('createBindGroup');
    const matrixBinding = Array.from(bindGroup.entries).find(({ binding }) => binding === 1);
    assert.ok(matrixBinding && 'buffer' in matrixBinding.resource);
    assert.equal(matrixBinding.resource.buffer, replacement);
    assert.deepEqual(log.args('drawIndexed')[0], [36, 33]);

    sim.stop();
    backend.destroy();
    assert.equal(log.args('destroyDevice').length, 1);
});

test('WebGPU rejects missing adapters and canvas contexts', async (t) => {
    const { gpu } = webgpu();
    const requestAdapter = gpu.requestAdapter;
    gpu.requestAdapter = async () => null;
    const { canvas } = browser(t, {}, gpu);
    const sim = new Simulation(canvas);
    const backend = sim.getBackend();
    await assert.rejects(backend.init(canvas), /Adapter is null/);
    gpu.requestAdapter = requestAdapter;
    await assert.rejects(backend.init(canvas), /Context is null/);
});

test('WebGL reuses unchanged uploads and switches from triangles to a line strip', async (t) => {
    const { gl, log } = webgl();
    const { canvas } = browser(t, { webgl2: gl });
    const sim = new Simulation(canvas, { backend: 'webgl' });
    const backend = sim.getBackend();
    const box = new Cube(vector3(), 2, 2, 2);
    sim.add(box);
    await backend.init(canvas);
    const draw = () => backend.draw(box, 0, box.getVertexCallBuffer(), 0, box.getIndexBuffer());
    draw();
    log.clear();
    draw();
    assert.deepEqual(log.args('bufferSubData'), []);
    assert.deepEqual(log.args('drawElementsInstanced'), [
        [gl.TRIANGLES, 36, gl.UNSIGNED_INT, 0, 1]
    ]);
    await box.fill(color(0, 255));
    box.setWireframe(true);
    draw();
    assert.deepEqual(
        log.args('bufferSubData').map(([target]) => target),
        [gl.ARRAY_BUFFER, gl.ELEMENT_ARRAY_BUFFER]
    );
    assert.deepEqual(log.args('drawElementsInstanced').at(-1), [
        gl.LINE_STRIP,
        20,
        gl.UNSIGNED_INT,
        0,
        1
    ]);
});

for (const type of ['webgl', 'webgpu'] as const) {
    test(`${type} restores only the overwritten part of a cached draw`, async (t) => {
        const { gl, log: glLog } = webgl();
        const { context, gpu, log: gpuLog } = webgpu();
        const { canvas } = browser(t, { webgl2: gl, webgpu: context }, gpu);
        const sim = new Simulation(canvas, { backend: type });
        const backend = sim.getBackend();
        const a = new Square(vector2(), 4, 4);
        const b = new Square(vector2(), 8, 8);
        sim.add(a);
        sim.add(b);
        await backend.init(canvas);
        backend.renderStart(canvas);
        const draw = (obj: typeof a, vertexOffset: number, indexOffset: number) => {
            backend.preRender(sim.getScene());
            backend.draw(
                obj,
                vertexOffset,
                obj.getVertexCallBuffer(),
                indexOffset,
                obj.getIndexBuffer()
            );
            backend.finishRender();
        };
        const restore = () => {
            glLog.clear();
            gpuLog.clear();
            draw(a, 0, 0);
            return type === 'webgl'
                ? glLog
                      .args('bufferSubData')
                      .map(([target]) => (target === gl.ARRAY_BUFFER ? 'vertex' : 'index'))
                : gpuLog
                      .args('writeBuffer')
                      .filter(
                          ([buffer]) =>
                              buffer.usage & (GPUBufferUsage.VERTEX | GPUBufferUsage.INDEX)
                      )
                      .map(([buffer]) =>
                          buffer.usage & GPUBufferUsage.VERTEX ? 'vertex' : 'index'
                      );
        };
        const vertices = a.getVertexCallBuffer().byteLength;
        const indices = a.getIndexBuffer().byteLength;
        // Allocate enough space for both objects before testing overlapping writes.
        draw(b, vertices, indices);
        draw(a, 0, 0);
        draw(b, vertices / 2, indices);
        assert.deepEqual(restore(), ['vertex']);
        draw(b, vertices, indices / 2);
        assert.deepEqual(restore(), ['index']);
        assert.deepEqual(restore(), []);
    });
}

test('WebGL uploads resized positions after the first draw', async (t) => {
    const clock = installClock(t);
    const { gl, log } = webgl();
    const { canvas } = browser(t, { webgl2: gl });
    const sim = new Simulation(canvas, { backend: 'webgl' });
    const square = new Square(vector2(), 4, 6);
    sim.add(square);
    await sim.start();
    await clock.step();
    const vertexWrites = () =>
        log.args('bufferSubData').filter(([target]) => target === gl.ARRAY_BUFFER);
    near(vertexWrites()[0][2].subarray(0, 3), [-2, 3, 0]);
    log.clear();
    await square.setWidth(10);
    await clock.step();
    assert.equal(vertexWrites().length, 1);
    near(vertexWrites()[0][2].subarray(0, 3), [-5, 3, 0]);
});

test('backends cache and independently release resources for a shared texture', async (t) => {
    const gl = webgl();
    const gpu = webgpu();
    const { canvas } = browser(t, { webgl2: gl.gl, webgpu: gpu.context }, gpu.gpu);
    const a = new Simulation(canvas, { backend: 'webgl' }).getBackend().as('webgl');
    const b = new Simulation(canvas, { backend: 'webgpu' }).getBackend().as('webgpu');
    await a.init(canvas);
    await b.init(canvas);
    const image = { width: 1, height: 1, data: new Uint8ClampedArray([1, 2, 3, 255]) };
    const texture = new api.Texture(image);
    const first = a.getResourceForTexture(texture);
    const second = b.getResourceForTexture(texture);
    assert.equal(a.getResourceForTexture(texture), first);
    assert.equal(b.getResourceForTexture(texture), second);
    assert.equal(gl.log.args('texImage2D').length, 1);
    assert.equal(gpu.log.args('writeTexture').length, 1);
    texture.dispose();
    texture.dispose();
    assert.deepEqual(gl.log.args('deleteTexture'), [[first]]);
    assert.equal(gpu.log.args('destroyTexture').length, 1);
    assert.throws(() => a.getResourceForTexture(texture), /unavailable/);
    assert.throws(() => b.getResourceForTexture(texture), /unavailable/);

    const shared = new api.Texture(image);
    a.getResourceForTexture(shared);
    const remaining = b.getResourceForTexture(shared);
    a.destroy();
    assert.equal(gl.log.args('deleteTexture').length, 2);
    assert.equal(b.getResourceForTexture(shared), remaining);
    shared.dispose();
    assert.equal(gl.log.args('deleteTexture').length, 2);
    assert.equal(gpu.log.args('destroyTexture').length, 2);
    b.destroy();
});
test('one shader compiles separate modules for distinct WebGPU devices', () => {
    const a = webgpu(),
        b = webgpu();
    const shader = api.defaultWebGPUShader;
    shader.init(a.device);
    shader.init(b.device);
    assert.notEqual(shader.getModule(a.device), shader.getModule(b.device));
    assert.equal(shader.getModule(a.device), shader.getModule(a.device));
    assert.equal(a.log.args('createShaderModule').length, 1);
});

test('WebGL alternates canvases without sharing programs, attributes or instance buffers', async (t) => {
    async function setup() {
        const { gl, log } = webgl();
        const { canvas } = browser(t, { webgl2: gl });
        const sim = new Simulation(canvas, { backend: 'webgl' });
        const backend = sim.getBackend();
        const obj = new Instance(new Cube(vector3(), 1, 1, 1), 2);
        sim.add(obj);
        await backend.init(canvas);
        const program = api.defaultWebGLShader.getShaderProgram();
        const draw = () => backend.draw(obj, 0, obj.getVertexCallBuffer(), 0, obj.getIndexBuffer());
        return { log, program, draw };
    }

    const a = await setup();
    const b = await setup();
    assert.notEqual(a.program, b.program);
    for (const { log, program, draw } of [a, b, a]) {
        log.clear();
        draw();
        assert.equal(log.args('useProgram')[0][0], program);
        assert.ok(log.args('vertexAttribPointer').length > 0);
        assert.ok(log.args('uniformMatrix4fv').length > 0);
        assert.equal(log.args('linkProgram').length, 0);
    }
});

test('WebGPU recreates object buffers on device changes and rewrites uniforms after removal', async (t) => {
    const obj = new Instance(new Cube(vector3(1, 2, 3), 1, 1, 1), 2);
    async function setup() {
        const { context, gpu, log } = webgpu();
        const { canvas } = browser(t, { webgpu: context }, gpu);
        const sim = new Simulation(canvas, { backend: 'webgpu' });
        const backend = sim.getBackend();
        await backend.init(canvas);
        backend.renderStart(canvas);
        const draw = () => {
            log.clear();
            backend.preRender(sim.getScene());
            backend.draw(obj, 0, obj.getVertexCallBuffer(), 0, obj.getIndexBuffer());
            backend.finishRender();
            return log
                .args('writeBuffer')
                .filter(([buffer]) => buffer.usage & GPUBufferUsage.UNIFORM);
        };
        return { sim, draw, log };
    }

    const a = await setup();
    const b = await setup();
    a.sim.add(obj);
    assert.ok(a.draw().length > 0);
    const uniform = obj.getUniformBuffer()!.getBuffer();
    const matrices = obj.getInstanceGpuBuffer()!.getBuffer();
    a.sim.remove(obj, true);
    b.sim.add(obj);
    assert.ok(b.draw().length > 0);
    assert.notEqual(obj.getUniformBuffer()!.getBuffer(), uniform);
    assert.notEqual(obj.getInstanceGpuBuffer()!.getBuffer(), matrices);
    assert.ok(b.log.args('writeBuffer').some(([buffer]) => buffer.usage & GPUBufferUsage.STORAGE));
    assert.equal(b.draw().length, 0);
    b.sim.remove(obj);
    b.sim.add(obj);
    assert.ok(b.draw().length > 0);
    assert.equal(b.log.args('createBindGroup').length, 1);
});

test('transparent planes sort by geometry depth when their origins coincide', async (t) => {
    const clock = installClock(t);
    const { gl } = webgl();
    const { canvas } = browser(t, { webgl2: gl });
    const sim = new Simulation(canvas, { backend: 'webgl' });
    const points = (z: number) => [api.vertex(0, 0, z), api.vertex(1, 0, z), api.vertex(0, 1, z)];
    const tint = color(255, 0, 0, 0.5);
    const nearPlane = new api.Plane(vector3(), points(-3), tint);
    const farPlane = new api.Plane(vector3(), points(-8), tint);
    sim.add(farPlane);
    sim.add(nearPlane);
    const draw = t.mock.method(sim.getBackend(), 'draw', () => {});
    await sim.start();
    await clock.step();
    assert.deepEqual(
        draw.mock.calls.map((c) => c.arguments[0]),
        [farPlane, nearPlane]
    );
    draw.mock.resetCalls();
    nearPlane.setPoints(points(-12));
    await clock.step();
    assert.deepEqual(
        draw.mock.calls.map((c) => c.arguments[0]),
        [nearPlane, farPlane]
    );
    sim.stop();
});

test('nested drawables keep opaque children first and transparent 2D slots stable', async (t) => {
    const clock = installClock(t);
    const { gl } = webgl();
    const { canvas } = browser(t, { webgl2: gl });
    const sim = new Simulation(canvas, { backend: 'webgl' });
    const tint = color(255, 0, 0, 0.5);
    const parent = new Cube(vector3(0, 0, -10), 1, 1, 1, tint);
    const child = new Cube(vector3(0, 0, 6), 1, 1, 1, tint);
    const opaque = new Cube(vector3(), 1, 1, 1);
    const overlay = new Square(vector2(), 2, 2, tint);
    parent.add(child);
    parent.add(overlay);
    parent.add(opaque);
    sim.add(parent);
    const draw = t.mock.method(sim.getBackend(), 'draw', () => {});
    await sim.start();
    await clock.step();
    assert.deepEqual(
        draw.mock.calls.map((c) => c.arguments[0]),
        [opaque, parent, overlay, child]
    );
    draw.mock.resetCalls();
    child.getRelativePos()[2] = -6;
    await clock.step();
    assert.deepEqual(
        draw.mock.calls.map((c) => c.arguments[0]),
        [opaque, child, overlay, parent]
    );
    sim.stop();
});

test('transparent 3D siblings swap draw order when the camera turns around', async (t) => {
    const clock = installClock(t);
    const { gl } = webgl();
    const { canvas } = browser(t, { webgl2: gl });
    const camera = new api.Camera(vector3());
    const sim = new Simulation(canvas, { backend: 'webgl', camera });
    const a = new Cube(vector3(0, 0, -5), 1, 1, 1, color(255, 0, 0, 0.5));
    const b = new Cube(vector3(0, 0, -10), 1, 1, 1, color(0, 255, 0, 0.5));
    sim.add(b);
    sim.add(a);
    const draw = t.mock.method(sim.getBackend(), 'draw', () => {});
    await sim.start();
    await clock.step();
    assert.deepEqual(
        draw.mock.calls.map((c) => c.arguments[0]),
        [b, a]
    );
    draw.mock.resetCalls();
    await camera.moveTo(vector3(0, 0, -15));
    await camera.rotateTo(vector3(0, Math.PI, 0));
    await clock.step();
    assert.deepEqual(
        draw.mock.calls.map((c) => c.arguments[0]),
        [a, b]
    );
    sim.stop();
});

test('WebGL packs a square into four ten-float vertex records', (t) => {
    const { gl } = webgl();
    const { canvas } = browser(t, { webgl2: gl });
    const sim = new Simulation(canvas, { backend: 'webgl' });
    const tile = new Square(vector2(), 4, 4);
    sim.add(tile);
    api.defaultWebGLShader.init(gl);
    assert.equal(tile.getVertexCallBuffer().byteLength, 160);
});

test('WebGL skips separate attributes when computing vertex stride and offsets', () => {
    const { gl, log } = webgl();
    const shader = new SimJSWebGLShader(
        'vertex source',
        'fragment source',
        [],
        () => {},
        () => {},
        () => ({
            attributeLocations: [
                { position: 3 },
                { transform: 16 },
                { tint: 4 },
                { uv: 2 }
            ] as const,
            uniformLocations: []
        }),
        ['transform', 'tint']
    );
    assert.equal(shader.getBufferLength(), 5);
    shader.init(gl);
    const buffer = new WebGLMemoBuffer(gl, gl.ARRAY_BUFFER, gl.DYNAMIC_DRAW, 100);
    shader.setupVertexAttributes(buffer, 32);
    assert.deepEqual(log.args('vertexAttribPointer'), [
        [0, 3, gl.FLOAT, false, 20, 32],
        [2, 2, gl.FLOAT, false, 20, 44]
    ]);
});

test('WebGL preserves packed offsets when an attribute is inactive in one context', () => {
    const shader = makeWebGLShader(() => {});
    const first = webgl();
    const second = webgl();
    first.gl.getAttribLocation = (_, name) => (name === 'position' ? -1 : 3);
    shader.init(first.gl);
    shader.init(second.gl);
    for (const { gl } of [first, second]) {
        const buffer = new WebGLMemoBuffer(gl, gl.ARRAY_BUFFER, gl.DYNAMIC_DRAW, 100);
        shader.setupVertexAttributes(buffer, 32, gl);
    }
    assert.deepEqual(first.log.args('enableVertexAttribArray'), [[3]]);
    assert.deepEqual(first.log.args('vertexAttribPointer'), [
        [3, 4, first.gl.FLOAT, false, 28, 44]
    ]);
    assert.deepEqual(second.log.args('vertexAttribPointer'), [
        [0, 3, second.gl.FLOAT, false, 28, 32],
        [1, 4, second.gl.FLOAT, false, 28, 44]
    ]);
});

test('texture-only material animation preserves packed vertices between frames', async (t) => {
    const clock = installClock(t);
    const { gl } = webgl();
    const { canvas } = browser(t, { webgl2: gl });
    const sim = new Simulation(canvas, { backend: 'webgl' });
    const tile = new Square(vector2(), 4, 4, color(255, 255, 255));
    sim.add(tile);
    api.defaultWebGLShader.init(gl);
    tile.getVertexCallBuffer();
    const version = tile.getVertexCacheVersion();
    const material = tile.getMaterial().clone();
    material.setTexture(
        api.Texture.from({ width: 1, height: 1, data: new Uint8ClampedArray([0, 0, 0, 255]) })
    );
    const animation = tile.setMaterial(material, 0.1);
    await clock.step(25);
    tile.getVertexCallBuffer();
    assert.equal(tile.getVertexCacheVersion(), version);
    await clock.drain();
    await animation;
    tile.getVertexCallBuffer();
    assert.equal(tile.getVertexCacheVersion(), version);
    assert.equal(tile.getMaterial().getTexture(), material.getTexture());
});

test('concurrent starts share a failure and a later start retries', async (t) => {
    installClock(t);
    const { gl } = webgl();
    const { canvas } = browser(t, { webgl2: gl });
    const sim = new Simulation(canvas, { backend: 'webgl' });
    const backend = sim.getBackend();
    const original = backend.init.bind(backend);
    let calls = 0;
    backend.init = async (canvas) => {
        if (++calls === 1) throw new Error('startup probe');
        await original(canvas);
    };
    const first = sim.start();
    assert.equal(sim.start(), first);
    await assert.rejects(first, /startup probe/);
    await sim.start();
    assert.equal(calls, 2);
    sim.stop();
});

test('stopping during startup keeps the resized simulation ready for a single resume', async (t) => {
    const clock = installClock(t);
    const { gl, log } = webgl();
    const { canvas } = browser(t, { webgl2: gl });
    const sim = new Simulation(canvas, { backend: 'webgl' });
    const init = t.mock.method(sim.getBackend(), 'init');
    const startup = sim.start();
    assert.equal(sim.start(), startup);
    sim.stop();
    sim.setCanvasSize(210, 100);
    await startup;
    assert.equal(clock.pending(), 0);
    near(sim.getCamera().getScreenSize(), [420, 200]);
    assert.deepEqual(log.args('viewport'), [[0, 0, 420, 200]]);
    await Promise.all([sim.start(), sim.start()]);
    assert.equal(init.mock.callCount(), 1);
    assert.equal(clock.pending(), 1);
    sim.dispose();
});

test('disposing during startup rejects every caller and releases resources once', async (t) => {
    const clock = installClock(t);
    const { gl } = webgl();
    const { canvas } = browser(t, { webgl2: gl });
    const sim = new Simulation(canvas, { backend: 'webgl' });
    const destroy = t.mock.method(sim.getBackend(), 'destroy');
    const startup = sim.start();
    assert.equal(sim.start(), startup);
    sim.dispose();
    await assert.rejects(startup, /disposed during startup/);
    await assert.rejects(sim.start(), /disposed/);
    assert.equal(destroy.mock.callCount(), 1);
    assert.equal(clock.pending(), 0);
});

test('shader initialization retries once per queued shader after startup fails', async (t) => {
    const clock = installClock(t);
    const { gl } = webgl();
    const { canvas } = browser(t, { webgl2: gl });
    const sim = new Simulation(canvas, { backend: 'webgl' });
    const shader = makeWebGLShader();
    const init = t.mock.method(shader, 'init');
    init.mock.mockImplementationOnce(() => {
        throw new Error('shader failed');
    });
    sim.preInitShader(shader);
    sim.scheduleShaderInit(shader);
    await assert.rejects(sim.start(), /shader failed/);
    assert.equal(clock.pending(), 0);
    assert.equal(sim.getBackend().isInitialized(), false);
    await sim.start();
    assert.equal(init.mock.callCount(), 2);
    assert.equal(clock.pending(), 1);
    sim.dispose();
});
