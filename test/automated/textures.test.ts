import assert from 'node:assert/strict';
import test from 'node:test';
import { api, installClock } from './harness.ts';

const { BasicMaterial, VertexColorMaterial, Square, Texture, color, vector2 } = api;

test('objects share a texture and retain independent material assignments', async () => {
    const data = new Uint8ClampedArray([255, 255, 255, 128]);
    const texture = Texture.from({ width: 1, height: 1, data });
    data.fill(255);
    const a = new Square(vector2(), 8, 8);
    const b = new Square(vector2(), 8, 8);
    a.setTexture(texture);
    b.setTexture(texture);
    assert.equal(texture.getPromise(), texture.getPromise());
    assert.equal(await texture.getPromise(), texture);
    assert.equal(a.isTransparent(), true);
    a.setTexture(null);
    assert.equal(b.getMaterial().getTexture(), texture);
    assert.equal(a.isTransparent(), false);
    texture.dispose();
    assert.equal(b.getMaterial().getReadyTexture(), null);
});

test('material transitions interpolate vertex colors and a replacement wins', async (t) => {
    const clock = installClock(t);
    const tile = new Square(vector2(), 8, 8, color(0, 0, 0));
    const target = new VertexColorMaterial([color(255, 0, 0, 0.5)]);
    const first = tile.setMaterial(target, 0.1);
    await clock.step(25);
    await clock.step(25);
    const red = tile.getMaterial().getVertexColors()[0].r;
    assert.ok(red > 0 && red < 255);
    assert.equal(tile.isTransparent(), true);
    await tile.setMaterial(new BasicMaterial(color(0, 255, 0)));
    await clock.drain();
    await first;
    assert.equal(tile.getColor().g, 255);
    assert.equal(tile.getMaterial().hasVertexColors(), false);
    await tile.setMaterial(target);
    assert.equal(tile.getMaterial().getVertexColors()[0].r, 255);
    assert.notEqual(tile.getMaterial().getVertexColors()[0], target.getVertexColors()[0]);
});

test('crossfades ignore disabled colors and blend missing entries from the fallback', async (t) => {
    const clock = installClock(t);
    const tile = new Square(vector2(), 8, 8, color(0, 0, 0));
    tile.getMaterial().setVertexColors([color(0, 255, 0)]);
    const target = new VertexColorMaterial([color(200, 0, 0, 0.5), color(0, 0, 100)]);
    const animation = tile.setMaterial(target, 0.1);
    await clock.step(25);
    await clock.step(25);
    const mix = tile.getMaterialMix();
    assert.ok(mix > 0 && mix < 1);
    const [first, second] = tile.getMaterial().getVertexColors();
    assert.deepEqual(first, color(200 * mix, 0, 0, 1 - 0.5 * mix));
    assert.deepEqual(second, color(0, 0, 100 * mix));
    await clock.drain();
    await animation;

    const flat = new BasicMaterial(color(0, 0, 0));
    flat.setVertexColors([color(200, 0, 0, 0.5), color(0, 0, 100)]);
    const reverse = tile.setMaterial(flat, 0.1);
    await clock.step(25);
    await clock.step(25);
    assert.equal(tile.getMaterial().getVertexColors()[0].r, 200 - 200 * tile.getMaterialMix());
    await clock.drain();
    await reverse;
    assert.equal(tile.getMaterial().hasVertexColors(), false);
});
