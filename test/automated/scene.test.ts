import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { api, browser, installClock, near, webgl, webgpu } from './harness.ts';
import { WebGLMemoBuffer } from '../../dist/buffers/webgl.js';
import {
    CachedArray,
    Float32ArrayCache,
    updateOrthoProjectionMatrix,
    updateProjectionMatrix,
    updateWorldProjectionMatrix
} from '../../dist/internalUtils.js';

const {
    Simulation,
    Camera,
    Cube,
    Square,
    EmptyElement,
    Instance,
    Polygon,
    color,
    vector2,
    vector3,
    vertex,
    mat4
} = api;

function scene(t: TestContext, options?: ConstructorParameters<typeof Simulation>[1]) {
    const { gl, log } = webgl();
    const dom = browser(t, { webgl2: gl });
    return { ...dom, gl, log, sim: new Simulation('canvas', options) };
}

test('canvas selection rejects invalid input and falls back to WebGL2', (t) => {
    const { sim, canvas, Canvas } = scene(t);
    assert.equal(sim.canvasRef, canvas);
    assert.equal(sim.getBackend().getBackendType(), 'webgl');
    assert.equal(api.webGLAvailable(canvas), true);
    assert.throws(() => new Simulation('missing'), /Cannot find canvas/);
    // @ts-expect-error Exercise validation for JavaScript callers.
    assert.throws(() => new Simulation({}), /invalid/);
    assert.throws(() => sim.getBackend().as('webgpu'), /Incompatible backend cast/);
    const detached = new Canvas();
    detached.parentElement = null;
    assert.throws(
        () => new Simulation(detached as unknown as HTMLCanvasElement),
        /Canvas parent is null/
    );
    const unsupported = new Canvas();
    unsupported.getContext = () => null;
    assert.throws(
        () => new Simulation(unsupported as unknown as HTMLCanvasElement),
        /WebGL and WebGPU not available/
    );
});

test('canvas events, fitting and resize callbacks use CSS dimensions and DPR', (t) => {
    const { sim, canvas, events } = scene(t);
    const sizes: [number, number][] = [];
    sim.onResize((...size) => sizes.push(size));
    sim.setCanvasSize(50, 40);
    assert.deepEqual([sim.getWidth(), sim.getHeight()], [100, 80]);
    assert.deepEqual(canvas.style, { width: '50px', height: '40px' });
    events.dispatchEvent(new Event('resize'));
    assert.deepEqual(sizes, [[50, 40]]);
    sim.fitElement();
    Object.defineProperty(canvas.parentElement, 'clientWidth', { value: 180 });
    events.dispatchEvent(new Event('resize'));
    assert.deepEqual(sizes, [
        [50, 40],
        [120, 80],
        [180, 80]
    ]);
    assert.deepEqual([sim.getWidth(), sim.getHeight()], [360, 160]);
    let clicks = 0;
    sim.on('click', function () {
        assert.equal(this, canvas);
        clicks++;
    });
    canvas.dispatchEvent(new Event('click'));
    assert.equal(clicks, 1);
});

test('camera updates and projection matrices map known points', async (t) => {
    const clock = installClock(t);
    const camera = new Camera(vector3(1, 2, 3));
    assert.ok(!camera.hasUpdated());
    camera.setScreenSize(vector2(800, 400));
    assert.equal(camera.getAspectRatio(), 2);
    assert.ok(camera.hasUpdated());
    camera.updateConsumed();
    assert.ok(!camera.hasUpdated());
    await camera.move(vector3(1, -2, 0));
    near(camera.getPos(), [2, 0, 3]);
    const movement = camera.moveTo(vector3(4, 5, 6), 0.1);
    await clock.drain(20);
    await movement;
    near(camera.getPos(), [4, 5, 6]);

    const perspective = updateProjectionMatrix(api.matrix4(), 2, 1, 100);
    near([perspective[0] * 2], [perspective[5]]);
    const view = api.matrix4();
    updateWorldProjectionMatrix(camera, view, api.matrix4());
    near(api.vec3.transformMat4(camera.getPos(), view), [0, 0, 0]);
    const ortho = updateOrthoProjectionMatrix(api.matrix4(), [800, 400]);
    near(api.vec3.transformMat4(vector3(), ortho), [-1, -1, 0]);
    near(api.vec3.transformMat4(vector3(800, 400), ortho), [1, 1, 0]);

    await camera.rotateTo(vector3(0, 0, Math.PI / 2));
    const rotation = camera.rotate(vector3(0, 0, Math.PI / 2), 0.1);
    await clock.drain(20);
    await rotation;
    near(camera.getRotation(), [0, 0, Math.PI]);
    assert.ok(camera.hasUpdated());
});

test('scene attach and detach propagate to descendants and soft removal retains buffers', (t) => {
    const { sim, gl } = scene(t);
    const group = new EmptyElement('group');
    const cube = new Cube(vector3(), 2, 2, 2);
    group.add(cube, 'child');
    assert.throws(() => cube.getShaderOrError(), /init/i);
    sim.add(group, 'root');
    assert.equal(cube.getParent(), group);
    assert.equal(cube.getParentSimOrError(), sim);
    assert.equal(cube.getId(), 'child');
    assert.equal(cube.getShader(), api.defaultWebGLShader);
    // @ts-expect-error Exercise validation for JavaScript callers.
    assert.throws(() => sim.add({}), /invalid SimulationElement/);
    const buffer = new WebGLMemoBuffer(gl, gl.ARRAY_BUFFER, gl.DYNAMIC_DRAW, 0);
    const destroy = t.mock.method(buffer, 'destroy');
    cube.setUniformBuffer(buffer);
    sim.removeId('root', true);
    assert.equal(destroy.mock.callCount(), 0);
    assert.equal(cube.isOnCanvas(), false);
    sim.add(group);
    sim.remove(group);
    assert.equal(destroy.mock.callCount(), 1);
    assert.deepEqual(sim.getScene(), []);
    sim.add(group);
    group.add(new EmptyElement(), 'late');
    group.removeId('late');
    assert.deepEqual(group.getChildren(), [cube]);
    sim.empty();
    assert.deepEqual(sim.getScene(), []);
    assert.ok(!group.hasChildren());
});

test('empty detaches all roots and descendants so they can join another scene', (t) => {
    const { sim, Canvas } = scene(t);
    const next = new Simulation(new Canvas() as unknown as HTMLCanvasElement);
    const group = new EmptyElement();
    const nested = new EmptyElement();
    const leaf = new Cube(vector3(), 1, 1, 1);
    const sibling = new Square(vector2(), 2, 2);
    group.add(nested);
    nested.add(leaf);
    sim.add(group);
    sim.add(sibling);
    const roots = sim.getScene();

    sim.empty();
    for (const obj of [group, nested, leaf, sibling]) {
        assert.equal(obj.getParentSim(), null);
        assert.equal(obj.getParent(), null);
        assert.equal(obj.hasChildren(), false);
    }
    assert.equal(roots.length, 0);
    next.add(group);
    group.add(leaf);
    assert.equal(group.getParentSim(), next);
    assert.equal(leaf.getParentSim(), next);
    assert.deepEqual(sim.getScene(), []);
});

test('moving a subtree between backends repacks vertices for the new shader', (t) => {
    const { sim, gl } = scene(t);
    const root = new EmptyElement();
    const tile = new Square(vector2(), 4, 4);
    root.add(tile);
    sim.add(root);
    api.defaultWebGLShader.init(gl);
    tile.getVertexCallBuffer();
    const version = tile.getVertexCacheVersion();

    const { context, gpu } = webgpu();
    const { canvas } = browser(t, { webgpu: context }, gpu);
    const next = new Simulation(canvas, { backend: 'webgpu' });
    next.add(root);
    assert.equal(sim.getScene().length, 0);
    assert.equal(tile.getParentSim(), next);
    assert.equal(tile.getShader(), api.defaultWebGPUShader);
    const packed = tile.getVertexCallBuffer();
    assert.ok(tile.getVertexCacheVersion() > version);
    assert.equal(packed.length, tile.getVertexCount() * api.defaultWebGPUShader.getBufferLength());
});

test('model matrices apply parent rotation, center offsets and the screen origin', async (t) => {
    const camera = new Camera(vector3());
    camera.setScreenSize(vector2(320, 200));
    const { sim } = scene(t, { camera });
    const parent = new Cube(vector3(10, 20, 0), 1, 1, 1);
    const child = new Cube(vector3(2, 0, 0), 1, 1, 1);
    parent.add(child);
    await parent.rotateTo(vector3(0, 0, Math.PI / 2));
    near(child.getPos(), [10, 22, 0]);
    child.setCenterOffset(vector3(1, 0, 0));
    near(child.getPos(), [10, 23, 0]);
    child.resetCenterOffset();
    await child.move(vector3(1, 0, 0));
    near(child.getPos(), [10, 23, 0]);

    const square = new Square(vector2(30, -15), 10, 10);
    sim.add(square);
    await square.rotate2d(Math.PI / 2);
    near(api.vec3.transformMat4(vector3(2, 0, 0), square.getModelMatrix()), [30, 187, 0]);
});

test('vertex and index caches track shape changes, while alpha and transforms stay separate', async (t) => {
    const { sim, canvas } = scene(t);
    await sim.getBackend().init(canvas);
    const square = new Square(vector2(), 10, 10, color(255));
    sim.add(square);
    const original = square.getVertexCallBuffer();
    const version = square.getVertexCacheVersion();
    const indices = square.getIndexBuffer();
    near(original.subarray(0, 10), [-5, 5, 0, 1, 0, 0, 1, 0, 0, 0]);
    await square.moveTo(vector3(10, 20));
    await square.fade(0.5);
    assert.ok(square.isTransparent());
    assert.equal(square.getVertexCallBuffer(), original);
    assert.equal(square.getVertexCacheVersion(), version);
    await square.fill(color(0, 255));
    near(square.getVertexCallBuffer().subarray(3, 7), [0, 1, 0, 1]);
    assert.ok(square.getVertexCacheVersion() > version);
    assert.equal(square.getIndexBuffer(), indices);
    square.setWireframe(true);
    square.setCullMode('back');
    assert.notEqual(square.getIndexBuffer(), indices);
    assert.deepEqual(JSON.parse(square.getObjectInfo()), {
        topology: 'line-strip',
        transparent: true,
        cullMode: 'back'
    });
});

test('instances delegate geometry and preserve matrices when changing count', () => {
    const element = new Cube(vector3(), 1, 1, 1);
    const instance = new Instance(element, 2);
    assert.ok(element.isInstanced);
    const translation = mat4.translation(vector3(4, 2, 1));
    instance.setInstance(1, translation);
    instance.setInstance(-1, translation);
    instance.setInstance(2, translation);
    assert.deepEqual(instance.getInstanceMatrices()[0], api.matrix4());
    near(instance.getInstanceBuffer().slice(16, 32), translation);
    assert.equal(instance.getIndexBuffer(), element.getIndexBuffer());
    instance.setInstanceCount(3);
    assert.equal(instance.getInstanceCount(), 3);
    assert.equal(instance.getInstanceMatrices()[1], translation);
    instance.setInstanceCount(1);
    assert.equal(instance.getInstanceCount(), 1);
    assert.throws(() => instance.setInstanceCount(-1), /less than 0/);
});

test('transform replaces the source element and clears temporary subdivisions', async (t) => {
    const { sim } = scene(t);
    const source = new Square(vector2(3, -4), 10, 10);
    const target = new Polygon(vector2(20, -5), [
        vertex(),
        vertex(4),
        vertex(6, 2),
        vertex(3, 5),
        vertex(0, 2)
    ]);
    sim.add(source);
    await api.transform(source, target, 0);
    assert.deepEqual(sim.getScene(), [target]);
    assert.equal(source.isOnCanvas(), false);
    assert.equal(source.getVertexCount(), 4);
    assert.equal(target.getVertexCount(), 5);
    near(target.getRelativePos(), [20, -5, 0]);
});

test('cache helpers retain storage and track logical length and vertex versions', () => {
    const array = new CachedArray();
    array.add(1);
    array.add(2);
    const backing = array.getArray();
    array.reset();
    array.add(3);
    assert.equal(array.getArray(), backing);
    assert.equal(array.length, 1);
    assert.equal(backing[0], 3);
    array.clearCache();
    assert.deepEqual(array.getArray(), []);
    const floats = new Float32ArrayCache();
    assert.ok(floats.shouldUpdate());
    floats.setCache([1, 2, 3, 4]);
    assert.equal(floats.getVertexCount(2), 2);
    assert.ok(!floats.shouldUpdate());
    floats.updated();
    assert.ok(floats.shouldUpdate());
    assert.equal(floats.getVersion(), 1);
    floats.setCache(floats.getCache());
    assert.equal(floats.getVersion(), 2);
});

test('animated resizing, rotation, color and opacity reach the requested values', async (t) => {
    const clock = installClock(t);
    const cube = new Cube(vector3(), 2, 4, 6, color(255));
    const square = new Square(vector2(), 4, 8);
    const circle = new api.Circle(vector2(), 2, undefined, 8);
    const duration = 0.12;
    const animations = [
        cube.move(vector3(10, 20, 30), duration),
        cube.rotate(vector3(0, 0, Math.PI), duration),
        cube.scale(2, duration),
        cube.fill(color(0, 255), duration),
        cube.fade(0.25, duration),
        square.setWidth(8, duration),
        square.setHeight(12, duration),
        circle.setRadius(6, duration)
    ];
    await clock.step(30);
    await clock.step(30);
    assert.ok(cube.getRelativePos()[0] > 0 && cube.getRelativePos()[0] < 10);
    assert.ok(square.getWidth() > 4 && square.getWidth() < 8);
    assert.ok(cube.getObjectAlpha() > 0.25 && cube.getObjectAlpha() < 1);
    await clock.drain(30);
    await Promise.all(animations);
    near(cube.getRelativePos(), [10, 20, 30]);
    near(cube.getRotation(), [0, 0, Math.PI]);
    assert.deepEqual(cube.getColor(), color(0, 255));
    assert.equal(cube.getObjectAlpha(), 0.25);
    assert.deepEqual([square.getWidth(), square.getHeight()], [8, 12]);
    cube.getGeometry().compute();
    circle.getGeometry().compute();
    near(cube.getVertices()[0], [-2, -4, 6]);
    near(circle.getVertices()[0], [0, 6, 0]);
});

test('instance buffer starts with identity transforms for every instance', () => {
    const copies = new Instance(new Cube(vector3(), 1, 1, 1), 2);
    const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    near(copies.getInstanceBuffer().subarray(0, 32), [...identity, ...identity]);
});

test('growing instance count keeps existing transforms in the upload buffer', () => {
    const copies = new Instance(new Cube(vector3(), 1, 1, 1), 1);
    const transform = mat4.translation(vector3(1, 2, 3));
    copies.setInstance(0, transform);
    copies.setInstanceCount(33);
    near(copies.getInstanceBuffer().subarray(0, 16), transform);
});

test('vertex color mode controls packed colors and transparency together', (t) => {
    const { sim, gl } = scene(t);
    const tile = new Square(vector2(), 4, 4, color(255, 0, 0));
    sim.add(tile);
    api.defaultWebGLShader.init(gl);
    const material = tile.getMaterial();
    material.setVertexColors([color(0, 255, 0, 0.5)]);
    const rgba = () => tile.getVertexCallBuffer().subarray(3, 7);

    for (const enabled of [true, false, true]) {
        material.setHasVertexColors(enabled);
        near(rgba(), enabled ? [0, 1, 0, 0.5] : [1, 0, 0, 1]);
        assert.equal(tile.isTransparent(), enabled);
        const version = tile.getVertexCacheVersion();
        rgba();
        assert.equal(tile.getVertexCacheVersion(), version);
    }
});

test('transparency uses fallback alpha only for missing corner colors', (t) => {
    const { sim, gl } = scene(t);
    const tile = new Square(vector2(), 4, 4, color(255, 0, 0, 0.5));
    sim.add(tile);
    api.defaultWebGLShader.init(gl);
    const material = tile.getMaterial();
    material.setHasVertexColors(true);
    material.setVertexColors([color(), color(), color()]);
    assert.equal(tile.isTransparent(), true);
    const alphaAt = (i: number) =>
        tile.getVertexCallBuffer()[i * tile.getShaderOrError().getBufferLength() + 6];
    assert.equal(alphaAt(3), 0.5);
    material.addVertexColor(color());
    tile.setSubdivisions(1);
    assert.equal(tile.isTransparent(), false);
    assert.equal(alphaAt(7), 1);
});

test('material setters and explicit in-place edits invalidate the vertex cache', (t) => {
    const { sim, gl } = scene(t);
    const tile = new Square(vector2(), 4, 4, color(255, 0, 0));
    sim.add(tile);
    api.defaultWebGLShader.init(gl);
    assert.equal(tile.getVertexCallBuffer()[3], 1);
    tile.getMaterial().setColor(color(0, 255, 0));
    assert.equal(tile.getVertexCallBuffer()[3], 0);
    tile.getColor().b = 255;
    tile.getMaterial().touchColors();
    assert.equal(tile.getVertexCallBuffer()[5], 1);
});

test('reparenting detaches the previous owner and rejects ancestor cycles', () => {
    const a = new EmptyElement(),
        b = new EmptyElement(),
        child = new EmptyElement();
    a.add(child);
    b.add(child);
    assert.deepEqual(a.getChildren(), []);
    assert.equal(child.getParent(), b);
    assert.throws(() => child.add(b), /cycle/);
    b.remove(child);
    assert.equal(child.getParent(), null);
});

test('descendant transforms track direct ancestor edits and reparenting', () => {
    const a = new EmptyElement(),
        b = new EmptyElement(),
        c = new EmptyElement();
    a.add(b);
    b.add(c);
    a.getRelativePos()[0] = 3;
    b.getRelativePos()[0] = 4;
    assert.equal(c.getModelMatrix()[12], 7);
    a.getRelativePos()[0] = 5;
    assert.equal(c.getModelMatrix()[12], 9);
    a.add(c);
    assert.equal(c.getModelMatrix()[12], 5);
});

test('nested 2D offsets rotate locally and screen height is applied once', (t) => {
    const camera = new Camera(vector3());
    camera.setScreenSize(vector2(320, 200));
    const { sim } = scene(t, { camera });
    const parent = new EmptyElement();
    parent.getRelativePos().set([10, -20, 0]);
    parent.getRotation()[2] = Math.PI / 2;
    const child = new Square(vector2(3, 0), 2, 2);
    child.setCenterOffset(vector3(2, 0, 0));
    parent.add(child);
    sim.add(parent);
    near(child.getPos(), [10, -15, 0]);
    near(mat4.getTranslation(child.getModelMatrix()), [10, 185, 0]);
    child.getCenterOffset()[0] = 4;
    camera.setScreenSize(vector2(320, 300));
    near(mat4.getTranslation(child.getModelMatrix()), [10, 287, 0]);
    near(child.getPos(), [10, -13, 0]);
});

test('instance transforms compose the parent, batch and template in order', (t) => {
    const camera = new Camera(vector3());
    camera.setScreenSize(vector2(320, 200));
    const { sim } = scene(t, { camera });
    const parent = new EmptyElement();
    parent.getRelativePos().set([10, -20, 0]);
    const tile = new Square(vector2(3, 0), 2, 2);
    tile.setCenterOffset(vector3(1, 0, 0));
    const batch = new Instance(tile, 2);
    batch.getRelativePos()[0] = 5;
    batch.getRotation()[2] = Math.PI / 2;
    parent.add(batch);
    sim.add(parent);
    near(batch.getPos(), [15, -16, 0]);
    near(mat4.getTranslation(batch.getModelMatrix()), [15, 184, 0]);
    near(mat4.getTranslation(tile.getModelMatrix()), [4, 200, 0]);
    const cube = new Cube(vector3(1, 0, 0), 2, 2, 2);
    const copies = new Instance(cube, 1);
    parent.add(copies);
    copies.getRelativePos()[2] = 7;
    near(copies.getWorldCenter(vector3()), [11, -20, 7]);
    cube.getRelativePos()[0] = 4;
    near(copies.getWorldCenter(vector3()), [14, -20, 7]);
});

test('render stamps expire after a failed draw and ancestor edits reach the next frame', async (t) => {
    const clock = installClock(t);
    const { sim } = scene(t);
    const root = new EmptyElement();
    const child = new Cube(vector3(2, 0, 0), 1, 1, 1);
    root.add(child);
    sim.add(root);
    const stamps: number[] = [];
    const positions: number[] = [];
    t.mock.method(sim.getBackend(), 'draw', () => {
        const stamp = sim.getRenderStamp();
        assert.ok(typeof stamp === 'number');
        stamps.push(stamp);
        positions.push(child.getPos()[0]);
        if (stamps.length === 1) throw new Error('draw failed');
    });
    await sim.start();
    await assert.rejects(clock.step(), /draw failed/);
    assert.equal(sim.getRenderStamp(), null);
    root.getRelativePos()[0] = 5;
    assert.equal(child.getPos()[0], 7);
    root.getRelativePos()[0] = 8;
    await clock.step();
    assert.equal(sim.getRenderStamp(), null);
    assert.notEqual(stamps[0], stamps[1]);
    assert.deepEqual(positions, [2, 10]);
    sim.dispose();
});
