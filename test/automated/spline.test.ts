import assert from 'node:assert/strict';
import test from 'node:test';
import { api, near } from './harness.ts';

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
