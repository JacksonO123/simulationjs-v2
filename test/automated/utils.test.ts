import assert from 'node:assert/strict';
import test from 'node:test';
import { api, installClock, near } from './harness.ts';
import { GlobalInfo } from '../../dist/globals.js';

const {
    Color,
    Material,
    BasicMaterial,
    VertexColorMaterial,
    color,
    colorf,
    vertex,
    vector2,
    vector3,
    vector4
} = api;

test('colors convert between raw channels, normalized render values and vectors', () => {
    const original = color(255, 51, 0, 0.5);
    assert.deepEqual(original.toBuffer(), [1, 0.2, 0, 0.5]);
    assert.deepEqual(original.toObject(), { r: 1, g: 0.2, b: 0, a: 0.5 });
    assert.deepEqual(Color.fromVec4(original.toVec4()), original);
    const clone = original.clone();
    clone.setValues(colorf(51));
    assert.deepEqual(original.diff(clone), color(204, 0, -51, -0.5));
    assert.ok(original.isTransparent());
    assert.ok(!clone.isTransparent());
});

test('vertex setters and clones preserve independent position, color and UV data', () => {
    const point = vertex();
    assert.equal(point.getColor(), null);
    point.setPos(vector3(1, 2, 3));
    point.setX(4);
    point.setY(5);
    point.setZ(6);
    point.setColor(color(10));
    point.setUv(vector2(0.25, 0.5));
    const clone = point.clone();
    assert.deepEqual(clone.getPos(), vector3(4, 5, 6));
    clone.setX(8);
    const clonedColor = clone.getColor();
    assert.ok(clonedColor);
    clonedColor.r = 20;
    clone.getUv()[0] = 0;
    assert.deepEqual(point.getPos(), vector3(4, 5, 6));
    assert.equal(point.getColor()?.r, 10);
    assert.deepEqual(point.getUv(), vector2(0.25, 0.5));
});

test('materials choose transparency from the active color mode and clone colors deeply', () => {
    assert.equal(new Material().isTransparent(), false);
    const basic = new BasicMaterial(color(0, 0, 0, 0.25));
    assert.ok(basic.isTransparent());
    basic.setHasVertexColors(true);
    assert.ok(!basic.isTransparent());
    const material = new VertexColorMaterial([color(255)]);
    material.addVertexColor(color(0, 0, 0, 0.25));
    assert.ok(material.isTransparent());
    const clone = material.clone();
    assert.ok(clone.hasVertexColors());
    clone.getVertexColors()[1].a = 1;
    clone.getColor().r = 50;
    assert.ok(!clone.isTransparent());
    assert.ok(material.isTransparent());
    assert.equal(material.getColor().r, 0);
});

test('default colors are returned as independent copies', () => {
    const info = new GlobalInfo();
    assert.deepEqual(info.getDefaultColor(), color());
    info.setDefaultColor(color(255));
    info.getDefaultColor().r = 0;
    assert.equal(info.getDefaultColor().r, 255);
});

test('vector conversions, distances and clone helpers preserve coordinates', () => {
    assert.deepEqual(api.vector3FromVector2(vector2(1, 2)), vector3(1, 2));
    assert.deepEqual(api.vector2FromVector3(vector3(1, 2, 3)), vector2(1, 2));
    assert.equal(api.distance2d(vector3(0, 0, 100), vector2(3, 4)), 5);
    assert.equal(api.distance3d(vector4(0, 0, 0, 100), vector3(2, 3, 6)), 7);
    const vectors = [vector3(1, 2, 3)];
    const clones = api.cloneVectors(vectors);
    const vertices = api.vectorsToVertex(vectors);
    clones[0][1] = 0;
    vertices[0].setX(0);
    assert.deepEqual(vectors[0], vector3(1, 2, 3));
    assert.deepEqual(api.matrix4(), api.mat4.identity());
});

test('numeric helpers handle boundaries and easings cover both halves', () => {
    assert.deepEqual(
        [-1, 2, 8].map((n) => api.clamp(n, 0, 5)),
        [0, 2, 5]
    );
    assert.equal(api.lerp(10, 20, 1.5), 25);
    const easingSamples = {
        linearStep: [0.25, 0.75],
        smoothStep: [0.15625, 0.84375],
        easeInOutExpo: [1 / 64, 63 / 64],
        easeInOutQuart: [1 / 32, 31 / 32],
        easeInOutQuad: [0.125, 0.875],
        easeInQuad: [1 / 16, 9 / 16],
        easeOutQuad: [7 / 16, 15 / 16],
        easeInQuart: [1 / 256, 81 / 256],
        easeOutQuart: [175 / 256, 255 / 256],
        easeInExpo: [2 ** -7.5, 2 ** -2.5],
        easeOutExpo: [1 - 2 ** -2.5, 1 - 2 ** -7.5]
    };
    for (const name of Object.keys(easingSamples) as (keyof typeof easingSamples)[]) {
        const samples = easingSamples[name];
        const easing = api[name];
        near([0, 0.25, 0.75, 1].map(easing), [0, ...samples, 1], 1e-10);
    }
});

test('random helpers use an exclusive upper bound and forward alpha', (t) => {
    const random = t.mock.method(Math, 'random', () => 0);
    assert.equal(api.randomInt(5, -2), -2);
    random.mock.mockImplementation(() => 0.99999);
    assert.equal(api.randomInt(5, -2), 4);
    assert.deepEqual(api.randomColor(0.5), colorf(254, 0.5));
});

test('color interpolation handles empty, singleton, clamped and two-stop inputs', () => {
    const start = color(0, 40, 0, 0);
    const end = color(200, 0, 80, 1);
    assert.deepEqual(api.interpolateColors([], 0.5), color());
    assert.deepEqual(api.interpolateColors([start], 0.5), start);
    assert.deepEqual(api.interpolateColors([start, end], -3), start);
    assert.deepEqual(api.interpolateColors([start, end], 3), end);
    assert.deepEqual(api.interpolateColors([start, end], 0.25), color(50, 30, 20, 0.25));
});

test('zero-duration transitions adjust synchronously without requesting frames', async (t) => {
    const clock = installClock(t);
    let adjustments = 0;
    const result = api.transitionValues(
        () => assert.fail('unexpected frame'),
        () => adjustments++,
        0
    );
    assert.equal(adjustments, 1);
    assert.equal(clock.pending(), 0);
    await result;
});

test('timed transitions deliver eased deltas and make one final adjustment', async (t) => {
    const clock = installClock(t);
    const frames: [number, number, number][] = [];
    let adjustments = 0;
    const result = api.transitionValues(
        (...frame) => frames.push(frame),
        () => adjustments++,
        0.1,
        (progress) => Math.min(progress, 1) ** 2
    );
    await clock.step(25);
    assert.equal(adjustments, 0);
    await clock.drain(25);
    await result;
    assert.equal(adjustments, 1);
    near(frames[0], [0, 0, 0]);
    let progress = 0;
    for (const [delta, time, previousProgress] of frames) {
        near([previousProgress], [progress]);
        progress += delta;
        near([progress], [Math.min(time, 1) ** 2]);
    }
    assert.ok(frames.some(([, time]) => time > 0 && time < 1));
    near([progress], [1]);
});

test('frameLoop carries callback state and stops scheduling when it returns false', async (t) => {
    const clock = installClock(t);
    const frames: [number, number][] = [];
    const start = api.frameLoop((dt, value: number) => {
        frames.push([dt, value]);
        if (frames.length === 1) return [value + 1];
        if (frames.length === 3) return false;
    });
    start(10);
    await clock.step(20);
    await clock.step(35);
    assert.deepEqual(
        frames.map(([, value]) => value),
        [10, 11, 11]
    );
    assert.equal(clock.pending(), 0);
});

test('frameLoop supplies the elapsed interval for each callback', async (t) => {
    const clock = installClock(t);
    const intervals: number[] = [];
    api.frameLoop((dt) => {
        intervals.push(dt);
    })();
    await clock.step(20);
    await clock.step(35);
    assert.deepEqual(intervals, [0, 20, 35]);
});

test('waitFor converts seconds to milliseconds and resolves when the timer fires', async (t) => {
    let callback: (() => void) | undefined;
    t.mock.method(globalThis, 'setTimeout', (fn: () => void, ms: number) => {
        assert.equal(ms, 125);
        callback = fn;
    });
    let finished = false;
    const waiting = api.waitFor(0.125).then(() => {
        finished = true;
    });
    assert.equal(finished, false);
    assert.ok(callback);
    callback();
    await waiting;
    assert.equal(finished, true);
});

test('transitions use elapsed time and clamp a late frame before easing', async (t) => {
    const clock = installClock(t);
    const times: number[] = [];
    const result = api.transitionValues(
        () => {},
        () => {},
        0.1,
        (time) => {
            times.push(time);
            return time;
        }
    );
    await clock.step(25);
    await clock.step(25);
    await clock.step(80);
    assert.deepEqual(times, [0, 0.25, 0.5, 1]);
    assert.equal(clock.pending(), 0);
    await result;
});

test('invalid durations and errors in scheduled callbacks reject without leaving frames', async (t) => {
    const clock = installClock(t);
    for (const duration of [-1, NaN, Infinity]) {
        await assert.rejects(
            api.transitionValues(
                () => {},
                () => {},
                duration
            ),
            RangeError
        );
    }
    const result = api.transitionValues(
        (_, time) => {
            if (time > 0) throw new Error('frame failed');
        },
        () => {},
        1
    );
    const rejection = assert.rejects(result, /frame failed/);
    await clock.step();
    await rejection;
    assert.equal(clock.pending(), 0);
});
