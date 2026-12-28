import assert from 'node:assert/strict';
import test from 'node:test';
import { api, browser, installClock, near, webgl, webgpu } from './harness.ts';

const {
    BezierCurve2d,
    CubicBezierCurve2d,
    Spline2d,
    vector2,
    vertex,
    splinePoint2d,
    continuousSplinePoint2d,
    color
} = api;

test('Bézier interpolation clamps endpoints and gives the expected quadratic position and direction', () => {
    assert.throws(() => new BezierCurve2d([]), /1 or more points/);
    const curve = new BezierCurve2d([vector2(), vector2(4, 8), vector2(8)]);
    near(curve.interpolate(-1), [0, 0]);
    near(curve.interpolate(2), [8, 0]);
    const [position, tangent] = curve.interpolateSlope(0.25);
    near(position, [2, 3]);
    near(tangent, [4, 4]);
    assert.ok(curve.estimateLength(100) > 8);
});

test('cubic curve preserves its detail and color stops', () => {
    const red = color(255);
    const blue = color(0, 0, 255);
    const curve = new CubicBezierCurve2d(
        [vector2(), vector2(0, 4), vector2(8, 4), vector2(8)],
        12,
        [red, blue]
    );
    assert.equal(curve.getDetail(), 12);
    assert.deepEqual(curve.getColors(), [red, blue]);
    near(curve.interpolate(0.5), [4, 3]);
});

test('spline point helpers resolve relative and inherited control offsets', () => {
    const first = splinePoint2d(vertex(12, 0, 0, color(255)), vector2(4), vector2(-4), 12);
    const next = continuousSplinePoint2d(vertex(24), vector2(-4), 8);
    assert.equal(first.getDetail(), 12);
    assert.deepEqual(first.getRawControls(), [vector2(4), vector2(-4)]);
    assert.deepEqual(first.getVectorArray(null, null), [
        vector2(),
        vector2(4),
        vector2(8),
        vector2(12)
    ]);
    assert.deepEqual(next.getVectorArray(vector2(12), vector2(4)), [
        vector2(12),
        vector2(16),
        vector2(20),
        vector2(24)
    ]);
    assert.deepEqual(next.getColors(first.getEnd().getColor()), [color(255), null]);
});

test('spline mesh tracks point edits, thickness and interpolation limits', async () => {
    const spline = new Spline2d(
        vertex(),
        [
            splinePoint2d(vertex(12), vector2(4), vector2(-4)),
            continuousSplinePoint2d(vertex(24), vector2(-4))
        ],
        2,
        20
    );
    near(spline.interpolate(0), [0, 0]);
    near(spline.interpolate(0.5), [12, 0]);
    near(spline.interpolate(1), [24, 0]);
    assert.ok(spline.getLength() > 20);
    const geometry = spline.getGeometry();
    const fullCount = spline.getVertexCount();
    assert.ok(fullCount > 4);
    await spline.setInterpolateStart(0.25);
    await spline.setInterpolateLimit(0.75);
    await spline.setThickness(4);
    geometry.compute();
    assert.ok(spline.getVertexCount() < fullCount);
    assert.ok(spline.getIndexBuffer().every((index) => index < spline.getVertexCount()));
    const [a] = spline.getVertices();
    const b = spline.getVertices().at(-1);
    near(a, [6, 2, 0]);
    assert.ok(b);
    near(b, [6, -2, 0]);
    const xs = spline.getVertices().map(([x]) => x);
    near([Math.min(...xs), Math.max(...xs)], [6, 18]);
    spline.updatePoint(1, continuousSplinePoint2d(vertex(36), vector2(-4)));
    near(spline.interpolate(1), [36, 0]);
});

test('empty splines expose empty geometry and zero-valued interpolation', () => {
    const spline = new Spline2d(vertex(), []);
    assert.equal(spline.getLength(), 0);
    assert.equal(spline.getVertexCount(), 0);
    near(spline.interpolate(0.5), [0, 0]);
});

test('explicit spline starts take priority over the previous endpoint and color', () => {
    const red = color(255);
    const blue = color(0, 0, 255);
    const point = new api.SplinePoint2d(
        vertex(30, 0, 0, blue),
        vertex(42),
        vector2(34),
        vector2(38),
        [vector2(4), vector2(-4)],
        4
    );
    const expected = [vector2(30), vector2(34), vector2(38), vector2(42)];
    assert.deepEqual(point.getVectorArray(vector2(12), vector2(9)), expected);
    assert.deepEqual(point.getColors(red), [blue, null]);
    const spline = new Spline2d(vertex(), [
        splinePoint2d(vertex(12, 0, 0, red), vector2(4), vector2(-4), 4),
        point
    ]);
    const secondCurveStart = spline.getVertices().findIndex(([x]) => x === 30);
    assert.deepEqual(spline.getMaterial().getVertexColors()[secondCurveStart], blue);
    spline.updatePoint(1, point);
    assert.deepEqual(point.getVectorArray(vector2(12), vector2(9)), expected);
    const plain = new api.SplinePoint2d(vertex(30), vertex(42), null, vector2(38), [
        vector2(),
        vector2(-4)
    ]);
    assert.deepEqual(plain.getColors(red), [null, null]);
    near(plain.getVectorArray(vector2(12), vector2(9))[1], [30, 0]);
});

test('fillAll animates each spline color from its own starting value', async (t) => {
    const clock = installClock(t);
    const point = new api.SplinePoint2d(
        vertex(0, 0, 0, color(200)),
        vertex(12, 0, 0, color(100)),
        vector2(4),
        vector2(8),
        [vector2(4), vector2(-4)],
        4
    );
    const spline = new Spline2d(vertex(0, 0, 0, color(80)), [
        point,
        continuousSplinePoint2d(vertex(24), vector2(-4), 4)
    ]);
    const result = spline.fillAll(color(0), 0.1, (p) => p * p);
    await clock.step(25);
    await clock.step(25);
    const remaining = 1 - 0.5 ** 2;
    near(
        [spline.getMaterial().getColor().r, ...point.getColors().map((c) => c?.r ?? -1)],
        [80 * remaining, 200 * remaining, 100 * remaining]
    );
    await clock.drain(25);
    await result;
    for (const c of spline.getMaterial().getVertexColors()) assert.deepEqual(c, color(0));
    await spline.fillAll(color(42));
    for (const c of spline.getMaterial().getVertexColors()) assert.deepEqual(c, color(42));
});

test('fillAll finalizes every stop and animates shared colors once', async (t) => {
    const clock = installClock(t);
    const shared = color(100);
    const points = [
        splinePoint2d(vertex(12, 0, 0, shared), vector2(4), vector2(-4), 4),
        continuousSplinePoint2d(vertex(24, 0, 0, shared), vector2(-4), 4),
        continuousSplinePoint2d(vertex(36, 0, 0, color(200)), vector2(-4), 4)
    ];
    const spline = new Spline2d(vertex(), points);
    const result = spline.fillAll(color(0), 0.1);
    await clock.step(25);
    await clock.step(25);
    near([shared.r], [50]);
    await clock.drain(25);
    await result;
    for (const point of points) assert.deepEqual(point.getEnd().getColor(), color(0));
    await spline.fillAll(color(42));
    for (const point of points) assert.deepEqual(point.getEnd().getColor(), color(42));
    for (const c of spline.getMaterial().getVertexColors()) assert.deepEqual(c, color(42));
});

for (const backend of ['webgl', 'webgpu'] as const) {
    test(`${backend} packs updated spline colors once per change`, async (t) => {
        const { context, gpu } = webgpu();
        const { canvas } = browser(t, { webgl2: webgl().gl, webgpu: context }, gpu);
        const spline = new Spline2d(vertex(0, 0, 0, color(80)), [
            splinePoint2d(vertex(12), vector2(4), vector2(-4), 4)
        ]);
        const sim = new api.Simulation(canvas, { backend });
        await sim.getBackend().init(canvas);
        sim.add(spline);
        near([spline.getVertexCallBuffer()[3]], [80 / 255]);
        const material = spline.getMaterial();
        material.setColor(color(10, 0, 0, 0.5));
        assert.equal(spline.isTransparent(), true);
        const colors = material.getVertexColors();
        near(spline.getVertexCallBuffer().subarray(3, 7), [10 / 255, 0, 0, 0.5]);
        const version = spline.getVertexCacheVersion();
        spline.isTransparent();
        spline.getVertexCallBuffer();
        assert.equal(material.getVertexColors(), colors);
        assert.equal(spline.getVertexCacheVersion(), version);
        material.getColor().r = 50;
        material.touchColors();
        near([spline.getVertexCallBuffer()[3]], [50 / 255]);
        await spline.fillAll(color(42));
        assert.equal(spline.isTransparent(), false);
        near([spline.getVertexCallBuffer()[3]], [42 / 255]);
    });
}

test('spline transparency includes fades, textures and pending materials', async (t) => {
    const clock = installClock(t);
    const spline = new Spline2d(vertex(), [splinePoint2d(vertex(12), vector2(4), vector2(-4), 4)]);
    await spline.fade(0.5);
    assert.equal(spline.isTransparent(), true);
    await spline.fade(1);
    const texture = new api.Texture({
        width: 1,
        height: 1,
        data: new Uint8ClampedArray([255, 255, 255, 128])
    });
    spline.setTexture(texture);
    assert.equal(spline.isTransparent(), true);
    spline.setTexture(null);
    assert.equal(spline.isTransparent(), false);
    const target = spline.getMaterial().clone();
    target.setTexture(texture);
    const transition = spline.setMaterial(target, 0.1);
    assert.equal(spline.isTransparent(), true);
    await clock.drain(25);
    await transition;
    assert.equal(spline.isTransparent(), true);
});

test('a material swap preserves transparency from explicit spline stops', async () => {
    const spline = new Spline2d(vertex(), [
        splinePoint2d(vertex(12, 0, 0, color(255, 0, 0, 0.5)), vector2(4), vector2(-4), 4)
    ]);
    await spline.setMaterial(new api.BasicMaterial(color(255)));
    assert.equal(spline.isTransparent(), true);
    await spline.fillAll(color(255));
    assert.equal(spline.isTransparent(), false);
});

test('a clip inside one sample interval keeps both endpoints and skips earlier colors', async () => {
    const spline = new Spline2d(vertex(), [
        splinePoint2d(vertex(12, 0, 0, color(255, 0, 0, 0.5)), vector2(4), vector2(-4), 4),
        continuousSplinePoint2d(vertex(24, 0, 0, color(0, 100)), vector2(-4), 4),
        continuousSplinePoint2d(vertex(36, 0, 0, color(0, 0, 100)), vector2(-4), 4)
    ]);
    await spline.setInterpolateStart(25 / 36);
    await spline.setInterpolateLimit(26 / 36);
    assert.equal(spline.isTransparent(), false);
    const vertices = spline.getVertices();
    near(
        vertices.map((v) => v[0]),
        [25, 26, 26, 25]
    );
    const colors = spline.getMaterial().getVertexColors();
    near(
        colors.map((c) => c.b),
        [100 / 12, 200 / 12, 200 / 12, 100 / 12]
    );
});

test('subdivided splines interpolate the original stroke colors only once', async (t) => {
    const { canvas } = browser(t, { webgl2: webgl().gl });
    const sim = new api.Simulation(canvas, { backend: 'webgl' });
    const spline = new Spline2d(vertex(0, 0, 0, color(0)), [
        splinePoint2d(vertex(12, 0, 0, color(200)), vector2(4), vector2(-4), 2)
    ]);
    sim.add(spline);
    spline.setSubdivisions(1);
    const packed = spline.getVertexCallBuffer();
    const stride = spline.getShaderOrError().getBufferLength();
    assert.ok(packed.every(Number.isFinite));
    assert.equal(spline.getMaterial().getVertexColors().length, 6);
    near(
        [0, 1, 2, 3, 4].map((i) => packed[i * stride + 3] * 255),
        [0, 50, 100, 150, 200]
    );
    sim.dispose();
});

test('short and stationary curves keep finite positions and colors', () => {
    const spline = new Spline2d(vertex(), [
        splinePoint2d(vertex(), vector2(), vector2(), 4),
        continuousSplinePoint2d(vertex(0.5), vector2(-0.1), 4)
    ]);
    near([spline.getLength()], [0.5]);
    near(spline.interpolate(1), [0.5, 0]);
    assert.ok(spline.getVertices().every((v) => v.every(Number.isFinite)));
    assert.ok(
        spline
            .getMaterial()
            .getVertexColors()
            .every((c) => Number.isFinite(c.a))
    );
});

test('non-finite curve and spline detail cannot start an unbounded sampling loop', () => {
    const curve = new BezierCurve2d([vector2(), vector2(1)]);
    assert.throws(() => curve.estimateLength(Infinity), /Invalid curve detail/);
    const point = splinePoint2d(vertex(12), vector2(4), vector2(-4), Infinity);
    assert.throws(() => new Spline2d(vertex(), [point]), /Invalid spline detail/);
});
