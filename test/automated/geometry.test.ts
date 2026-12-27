import assert from 'node:assert/strict';
import test from 'node:test';
import type { Cube as CubeElement, SimulationElement3d } from '../../dist/index.js';
import { api, browser, installClock, near, webgpu } from './harness.ts';
import { getVertexAndIndexSize } from '../../dist/internalUtils.js';
import { TraceLinesGeometry } from '../../dist/geometry.js';

const {
    Cube,
    Square,
    Circle,
    OutlineCircle,
    Plane,
    Polygon,
    Line2d,
    Line3d,
    EmptyElement,
    TraceLines2d,
    TraceLines3d,
    color,
    vector2,
    vector3,
    vertex
} = api;

function verifyIndices(element: SimulationElement3d, count: number) {
    const indices = element.getIndexBuffer();
    assert.equal(indices.length, count);
    assert.ok(indices.every((index) => index < element.getVertexCount()));
}

function triangles(element: SimulationElement3d) {
    const indices = Array.from(element.getIndexBuffer());
    const vertices = element.getVertices();
    if (element.getGeometryTopology() === 'strip') {
        return indices.slice(2).map((index, i) => {
            const [a, b] = indices.slice(i, i + 2);
            return (i % 2 === 0 ? [a, b, index] : [b, a, index]).map((j) => vertices[j]);
        });
    }
    const result = [];
    for (let i = 0; i < indices.length; i += 3) {
        result.push(indices.slice(i, i + 3).map((j) => vertices[j]));
    }
    return result;
}

function signedArea([[ax, ay], [bx, by], [cx, cy]]: Iterable<number>[]) {
    return ((bx - ax) * (cy - ay) - (by - ay) * (cx - ax)) / 2;
}

function verifyPlanarMesh(element: SimulationElement3d, expectedArea: number) {
    const areas = triangles(element).map(signedArea);
    assert.ok(areas.length > 0);
    assert.ok(areas.every((area) => Math.sign(area) === Math.sign(areas[0]) && area !== 0));
    near([Math.abs(areas.reduce((sum, area) => sum + area, 0))], [expectedArea]);
}

function verifyCubeFaces(cube: CubeElement, halfExtents: [number, number, number]) {
    assert.equal(new Set(cube.getVertices().map((point) => point.join(','))).size, 8);
    const faces = new Map<string, Set<string>>();
    for (const triangle of triangles(cube)) {
        const axis = halfExtents.findIndex(
            (extent, index) =>
                Math.abs(triangle[0][index]) === extent &&
                triangle.every((point) => point[index] === triangle[0][index])
        );
        assert.notEqual(axis, -1, 'triangle must lie on an exterior face');
        const sign = Math.sign(triangle[0][axis]);
        const projected = triangle.map((point) => [point[(axis + 1) % 3], point[(axis + 2) % 3]]);
        near(
            [signedArea(projected) * sign],
            [2 * halfExtents[(axis + 1) % 3] * halfExtents[(axis + 2) % 3]]
        );
        const face = `${axis}:${sign}`;
        const seen = faces.get(face) ?? new Set();
        const key = triangle
            .map((point) => point.join(','))
            .sort()
            .join('|');
        assert.ok(!seen.has(key), 'each face must have two distinct triangles');
        seen.add(key);
        faces.set(face, seen);
    }
    assert.equal(faces.size, 6);
    for (const face of faces.values()) assert.equal(face.size, 2);
}

test('triangle strips cover a convex polygon using its full area and consistent winding', () => {
    const polygon = new Polygon(vector2(), [
        vertex(),
        vertex(6),
        vertex(6, 2),
        vertex(3, 4),
        vertex(0, 2)
    ]);
    verifyIndices(polygon, 5);
    verifyPlanarMesh(polygon, 18);
});

test('square maintains centered geometry when dimensions change or scale', async (t) => {
    const square = new Square(vector2(50, -20), 4, 6);
    assert.equal(square.getGeometryTopology(), 'strip');
    verifyPlanarMesh(square, 24);
    verifyIndices(square, 4);
    await square.scale(2);
    await square.scaleWidth(0.5);
    await square.scaleHeight(3);
    assert.equal(square.getWidth(), 4);
    assert.equal(square.getHeight(), 36);
    await square.setWidth(10);
    await square.setHeight(8);
    const { context, gpu } = webgpu();
    const { canvas } = browser(t, { webgpu: context }, gpu);
    new api.Simulation(canvas).add(square);
    const packed = square.getVertexCallBuffer();
    assert.equal(packed.length, 40);
    const points = [0, 10, 20, 30].map((offset) => Array.from(packed.slice(offset, offset + 3)));
    assert.deepEqual(points.map((point) => point.join(',')).sort(), [
        '-5,-4,0',
        '-5,4,0',
        '5,-4,0',
        '5,4,0'
    ]);
    verifyPlanarMesh(square, 80);
    square.setWireframe(true);
    verifyIndices(square, 6);
});

test('cube has eight corners and two triangles per face, including after resize', async () => {
    const cube = new Cube(vector3(), 2, 4, 6);
    assert.equal(cube.getGeometryTopology(), 'list');
    assert.equal(cube.getVertexCount(), 8);
    verifyIndices(cube, 36);
    verifyCubeFaces(cube, [1, 2, 3]);
    await cube.setWidth(4);
    await cube.setHeight(6);
    await cube.setDepth(8);
    await cube.scale(2);
    cube.getGeometry().compute();
    verifyCubeFaces(cube, [4, 6, 8]);
    cube.setWireframe(true);
    verifyIndices(cube, 20);
});

test('circle vertices track detail and radius', async () => {
    const circle = new Circle(vector2(), 3, color(255), 4);
    assert.equal(circle.getVertexCount(), 4);
    for (const point of circle.getVertices()) near([Math.hypot(...point)], [3]);
    verifyPlanarMesh(circle, 18);
    await circle.setRadius(4);
    await circle.scale(2);
    circle.setDetail(8);
    circle.getGeometry().compute();
    verifyIndices(circle, 8);
    verifyPlanarMesh(circle, 128 * Math.SQRT2);
    for (const point of circle.getVertices()) near([Math.hypot(...point)], [8]);
});

test('outline circles default to wireframe', () => {
    const outline = new OutlineCircle(vector2(), 3, undefined, 4);
    assert.ok(outline.isWireframe());
    const indices = outline.getIndexBuffer();
    assert.equal(indices[0], indices.at(-1), 'the outline must close');
    assert.equal(new Set(indices).size, 4, 'all perimeter vertices must be drawn');
    for (let i = 1; i < indices.length; i++) {
        const a = outline.getVertices()[indices[i - 1]];
        const b = outline.getVertices()[indices[i]];
        near([Math.hypot(a[0] - b[0], a[1] - b[1])], [3 * Math.SQRT2]);
    }
});

test('plane replacement updates the geometry', () => {
    const points = [vertex(0, 0, 1), vertex(4, 0, 1), vertex(2, 2, 1)];
    const plane = new Plane(vector3(), points);
    verifyIndices(plane, 3);
    plane.setPoints([...points, vertex(0, 2, 1)]);
    plane.getGeometry().compute();
    assert.equal(plane.getVertexCount(), 4);
    verifyIndices(plane, 4);
});

test('polygon resize updates vertex colors and triangulation', async () => {
    const points = [vertex(0, 0, 0, color(0, 0, 255)), vertex(4), vertex(2, 2)];
    const polygon = new Polygon(
        vector2(),
        points.map((point) => point.clone()),
        color(0, 0, 255)
    );
    await polygon.setVertices([
        vertex(1, 2, 0, color(255)),
        vertex(5, 0),
        vertex(5, 3),
        vertex(0, 3)
    ]);
    polygon.getGeometry().compute();
    assert.equal(polygon.getVertexCount(), 4);
    verifyIndices(polygon, 4);
    near(polygon.getVertices()[0], [1, 2, 0]);
    assert.equal(polygon.getMaterial().getVertexColors()[0].r, 255);
    await polygon.setVertices([vertex(), vertex(2), vertex(2, 1)]);
    polygon.getGeometry().compute();
    verifyIndices(polygon, 3);
});

test('subdivision inserts edge midpoints, honors a limit and clears to base geometry', () => {
    const square = new Square(vector2(), 4, 2);
    square.setSubdivisions(1);
    const vertices = square.getVertices();
    assert.equal(vertices.length, 8);
    near(vertices[1], [0, 1, 0]);
    near(vertices[7], [-2, 0, 0]);
    verifyIndices(square, 8);
    square.subDivideTo(11);
    verifyIndices(square, 11);
    square.clearSubdivisions();
    assert.equal(square.getVertexCount(), 4);
    verifyIndices(square, 4);
});

test('geometry morphs from source vertices and returns to the original target geometry', async (t) => {
    const clock = installClock(t);
    const square = new Square(vector2(), 4, 2);
    const original = api.cloneVectors(square.getVertices());
    const source = original.map(([x, y, z]) => vector3(x + 10, y, z));
    const animation = square.animateVerticesFrom(source, 0.1);
    square.getGeometry().compute();
    near(square.getVertices()[0], [8, 1, 0]);
    await clock.step(50);
    await clock.step(50);
    square.getGeometry().compute();
    const [x, y, z] = square.getVertices()[0];
    assert.ok(x > -2 && x < 8, 'the vertex must be between its source and target');
    near([y, z], [1, 0]);
    await clock.drain(50);
    await animation;
    square.getGeometry().compute();
    assert.deepEqual(square.getVertices(), original);
});

test('line endpoints and thickness produce finite strips in 2D and 3D', async () => {
    const line2d = new Line2d(vertex(2, 3), vertex(6, 3), 2);
    const line3d = new Line3d(vertex(2, 3, 1), vertex(6, 3, 7), 2);
    line2d.getGeometry().compute();
    line3d.getGeometry().compute();
    verifyIndices(line2d, 4);
    verifyIndices(line3d, 4);
    near(line2d.getVertices()[2], [4, 2, 0]);
    near(line3d.getVertices()[2], [4, 1, 6]);
    await line3d.setStart(vector3(3, 4, 5));
    await line3d.setEnd(vector3(4, 0, 3));
    line3d.getGeometry().compute();
    near(line3d.getRelativePos(), [3, 4, 5]);
    near(line3d.getVertices()[2], [4, 1, 3]);
    const degenerate = new Line2d(vertex(), vertex());
    degenerate.getGeometry().compute();
    for (const point of degenerate.getVertices()) near(point, [0, 0, 0]);
});

test('trace geometry retains the latest points, clears indices, and accepts new points', () => {
    const trace = new TraceLinesGeometry(2);
    for (let i = 1; i <= 3; i++) trace.addVertex(vector3(i));
    assert.deepEqual(trace.getOrder(true), [
        [vector3(2), vector3(3)],
        [0, 1]
    ]);
    trace.clear();
    assert.equal(trace.getVertexCount(), 0);
    trace.addVertex(vector3(4));
    assert.deepEqual(trace.getOrder(true), [[vector3(4)], [0]]);
});

test('both trace elements use line strips and accept either vector size', () => {
    for (const Trace of [TraceLines2d, TraceLines3d]) {
        const trace = new Trace(color(255));
        trace.addPoint(vector2(1, 2));
        trace.addPoint(vector3(3, 4, 5), color(0, 255));
        assert.deepEqual(trace.getVertices(), [vector3(1, 2), vector3(3, 4, 5)]);
        assert.ok(trace.isWireframe());
        verifyIndices(trace, 2);
    }
    const empty = new EmptyElement('container');
    assert.equal(empty.getLabel(), 'container');
    assert.equal(empty.getVertexCount(), 0);
    verifyIndices(empty, 0);
});

test('a zero-vertex polygon has no index references', () => {
    const polygon = new Polygon(vector2(), []);
    verifyIndices(polygon, 0);
});

test('animated line endpoint updates keep the former endpoint untouched until progress advances', async (t) => {
    const clock = installClock(t);
    const line2d = new Line2d(vertex(), vertex(4), 2);
    const line3d = new Line3d(vertex(), vertex(4, 0, 2), 2);
    const moves = [line2d.setEnd(vector3(8), 0.1), line3d.setEnd(vector3(8, 0, 6), 0.1)];
    line2d.getGeometry().compute();
    line3d.getGeometry().compute();
    near(line2d.getVertices()[2], [4, 2, 0]);
    near(line3d.getVertices()[2], [4, 1, 2]);
    await clock.drain(30);
    await Promise.all(moves);
    line2d.getGeometry().compute();
    line3d.getGeometry().compute();
    near(line2d.getVertices()[2], [8, 2, 0]);
    near(line3d.getVertices()[2], [8, 1, 6]);
});

test('plane UVs follow perpendicular edges in 3D and preserve explicit coordinates', () => {
    const points = [vertex(3, 4, 5), vertex(5, 6, 7), vertex(4, 3, 5), vertex(6, 5, 7)];
    const plane = new Plane(vector3(), points);
    const geometry = plane.getGeometry();
    geometry.prepareUVs();
    near(geometry.getUV(0), [0, 1]);
    near(geometry.getUV(1), [1, 1]);
    near(geometry.getUV(2), [0, 0]);
    near(geometry.getUV(3), [1, 0]);

    points[0].setUV(vector2(0, 0));
    points[2].setUV(vector2(0.25, 0.75));
    plane.setPoints(points);
    geometry.prepareUVs();
    near(geometry.getUV(0), [0, 0]);
    near(geometry.getUV(1), [1, 1]);
    near(geometry.getUV(2), [0.25, 0.75]);
    near(geometry.getUV(3), [1, 0]);

    points[1].setUV(vector2(0.4, 0.6));
    points[3].setUV(vector2(0.8, 0.2));
    plane.setPoints(points);
    geometry.prepareUVs();
    points.forEach((point, i) => near(geometry.getUV(i), point.getUv()));
});

test('plane UV projection skips repeated points and handles collinear geometry', () => {
    const plane = new Plane(vector3(), [vertex(), vertex(), vertex(0, 0, 2), vertex(0, 3, 0)]);
    const geometry = plane.getGeometry();
    geometry.prepareUVs();
    near(geometry.getUV(2), [1, 1]);
    near(geometry.getUV(3), [0, 0]);

    plane.setPoints([vertex(), vertex(1), vertex(2)]);
    geometry.prepareUVs();
    near(geometry.getUV(1), [0.5, 0]);
});
test('subdivision terminates on empty shapes and polygon recomputation is stable', () => {
    new Polygon(vector2(), []).subDivideTo(20);
    new Polygon(vector2(), [vertex()]).subDivideTo(20);
    const polygon = new Polygon(vector2(), [vertex(), vertex(4), vertex(2, 3)]);
    polygon.setSubdivisions(1);
    polygon.getGeometry().compute();
    assert.equal(polygon.getVertexCount(), 6);
    polygon.clearSubdivisions();
    assert.equal(polygon.getVertexCount(), 3);
});

test('clearing a vertex limit resets target-count subdivision and preserves finite levels', () => {
    const square = new Square(vector2(), 4, 2);
    square.subDivideTo(11);
    for (const limit of [NaN, Infinity, 0, -1, 2.5]) {
        assert.throws(() => square.setSubdivisionVertexLimit(limit), RangeError);
        assert.throws(() => square.subDivideTo(limit), RangeError);
    }
    square.getGeometry().compute();
    verifyIndices(square, 11);
    square.clearSubdivisionVertexLimit();
    assert.equal(square.getVertexCount(), 4);
    verifyIndices(square, 4);
    square.setSubdivisions(2, 9);
    verifyIndices(square, 9);
    square.clearSubdivisionVertexLimit();
    verifyIndices(square, 16);
});

test('partial subdivision interpolates UVs and colors along original polygon edges', (t) => {
    const { context, gpu } = webgpu();
    const { canvas } = browser(t, { webgpu: context }, gpu);
    const polygon = new Polygon(vector2(), [
        vertex(0, 0, 0, color(255, 0, 0, 0), vector2(0, 0)),
        vertex(4, 0, 0, color(0, 255, 0), vector2(0.8, 0.4)),
        vertex(4, 4, 0, color(0, 0, 255), vector2(1, 1)),
        vertex(0, 4, 0, color(255, 255, 255), vector2(0.2, 1))
    ]);
    new api.Simulation(canvas).add(polygon);
    const attributes = (i: number) => polygon.getVertexCallBuffer().slice(i * 10 + 3, i * 10 + 9);
    polygon.subDivideTo(10);
    near(attributes(1), [0.75, 0.25, 0, 0.25, 0.2, 0.1]);
    near(attributes(4), [0, 1, 0, 1, 0.8, 0.4]);
    near(attributes(9), [1, 0.5, 0.5, 0.5, 0.1, 0.5]);
    assert.equal(polygon.getMaterial().getVertexColors().length, 4);
    polygon.clearSubdivisions();
    near(attributes(1), [0, 1, 0, 1, 0.8, 0.4]);
});

test('concave L-shaped polygon keeps its full area in either winding', () => {
    const points = [vertex(), vertex(3), vertex(3, 1), vertex(1, 1), vertex(1, 3), vertex(0, 3)];
    for (const contour of [points, points.slice().reverse()]) {
        const polygon = new Polygon(vector2(), contour);
        verifyIndices(polygon, 12);
        verifyPlanarMesh(polygon, 5);
    }
});

test('repeated corners preserve the concave fill and original vertex indices', () => {
    const points = [vertex(), vertex(3), vertex(3, 1), vertex(1, 1), vertex(1, 3), vertex(0, 3)];
    for (const contour of [points, points.slice().reverse()]) {
        const [first, second, ...rest] = contour;
        const polygon = new Polygon(vector2(), [
            first,
            second,
            second.clone(),
            ...rest,
            first.clone(),
            first.clone()
        ]);
        verifyIndices(polygon, 12);
        verifyPlanarMesh(polygon, 5);
        assert.deepEqual(new Set(polygon.getIndexBuffer()), new Set([0, 1, 3, 4, 5, 6]));
        assert.equal(polygon.getVertexCount(), 9);
        assert.equal(polygon.getPackedVertexCount(), 9);
    }
});

test('an unclippable contour never returns a partial fill', () => {
    const polygon = new Polygon(vector2(), [
        vertex(),
        vertex(3),
        vertex(3, 1),
        vertex(1, 1),
        vertex(1, 3),
        vertex(0, 3),
        vertex(1, 1)
    ]);
    verifyIndices(polygon, 0);
    assert.equal(polygon.getTreeVertexCount(), polygon.getVertexCount());
});

test('WebGPU reserves space for repeated vertices omitted from the fill', async (t) => {
    const { context, gpu, log } = webgpu();
    const { canvas } = browser(t, { webgpu: context }, gpu);
    const sim = new api.Simulation(canvas, { backend: 'webgpu' });
    const polygon = new Polygon(vector2(), [
        vertex(),
        vertex(3),
        vertex(3, 1),
        vertex(1, 1),
        vertex(1, 3),
        vertex(0, 3),
        ...Array.from({ length: 24 }, () => vertex())
    ]);
    sim.add(polygon);
    const backend = sim.getBackend();
    await backend.init(canvas);
    backend.renderStart(canvas);
    backend.preRender(sim.getScene());
    backend.draw(polygon, 0, polygon.getVertexCallBuffer(), 0, polygon.getIndexBuffer());
    backend.finishRender();
    assert.deepEqual(log.args('drawIndexed'), [[12, 1]]);
});

test('packed counts follow cube texture changes and independent instance materials', (t) => {
    const { context, gpu } = webgpu();
    const { canvas } = browser(t, { webgpu: context }, gpu);
    const sim = new api.Simulation(canvas, { backend: 'webgpu' });
    const cube = new Cube(vector3(), 1, 1, 1);
    const batch = new api.Instance(cube, 5);
    const root = new EmptyElement();
    root.add(batch);
    sim.add(root);
    const texture = api.Texture.from({ width: 1, height: 1, data: new Uint8ClampedArray(4) });
    t.mock.method(root, 'getShaderOrError', () => {
        throw new Error('Empty groups have no packed vertices');
    });
    function check(expected: number) {
        assert.deepEqual(getVertexAndIndexSize(sim.getScene()), [
            batch.getVertexCallBuffer().length,
            batch.getIndexBuffer().length
        ]);
        assert.equal(batch.getPackedVertexCount(), expected);
        assert.equal(root.getTreeVertexCount(), expected);
        assert.equal(
            batch.getVertexCallBuffer().length,
            expected * batch.getShaderOrError().getBufferLength()
        );
    }
    check(8);
    cube.setTexture(texture);
    check(24);
    batch.setTexture(null);
    check(8);
    batch.setTexture(texture);
    cube.setTexture(null);
    check(24);
    batch.setWireframe(true);
    check(8);
});

test('each textured cube face uses the full texture and preserves its corner colors', (t) => {
    const { context, gpu } = webgpu();
    const { canvas } = browser(t, { webgpu: context }, gpu);
    const sim = new api.Simulation(canvas, { backend: 'webgpu' });
    const cube = new Cube(vector3(), 1, 1, 1);
    sim.add(cube);
    const corners = cube.getGeometry().getVertices();
    cube.getMaterial().setHasVertexColors(true);
    cube.getMaterial().setVertexColors(corners.map((_, i) => color(i * 30, 0, 0)));
    cube.setTexture(api.Texture.from({ width: 1, height: 1, data: new Uint8ClampedArray(4) }));
    const buffer = cube.getVertexCallBuffer();
    const stride = cube.getShaderOrError().getBufferLength();
    const indices = cube.getIndexBuffer();
    const uses = corners.map(() => 0);
    const faceUVs = [
        [0, 1],
        [1, 1],
        [1, 0],
        [0, 0]
    ];
    for (let face = 0; face < 6; face++) {
        const start = face * faceUVs.length;
        assert.deepEqual(
            Array.from(indices.slice(face * 6, face * 6 + 6)),
            [0, 1, 2, 2, 3, 0].map((i) => start + i)
        );
        for (const [i, uv] of faceUVs.entries()) {
            const offset = (start + i) * stride;
            const corner = corners.findIndex((pos) =>
                pos.every((value, axis) => value === buffer[offset + axis])
            );
            assert.ok(corner >= 0);
            uses[corner]++;
            assert.equal(buffer[offset + 3], Math.fround((corner * 30) / 255));
            assert.deepEqual(Array.from(buffer.slice(offset + 7, offset + 9)), uv);
        }
    }
    assert.deepEqual(uses, Array(8).fill(3));
});
