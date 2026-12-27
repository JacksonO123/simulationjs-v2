import assert from 'node:assert/strict';
import test from 'node:test';
import { BufferRanges } from '../../dist/buffers/ranges.js';

test('each upload gets a fresh ID and invalidates only overlapping owners', () => {
    const ranges = new BufferRanges();
    const first = ranges.claim(0, 64);
    const adjacent = ranges.claim(64, 32);
    assert.ok(Number.isSafeInteger(first) && first > 0);
    assert.equal(ranges.owns(0, first), true);

    const replacement = ranges.claim(0, 64);
    assert.equal(ranges.owns(0, first), false);
    assert.equal(ranges.owns(0, replacement), true);
    assert.equal(ranges.owns(64, adjacent), true);

    const overlap = ranges.claim(32, 48);
    assert.equal(ranges.owns(0, replacement), false);
    assert.equal(ranges.owns(64, adjacent), false);
    assert.equal(ranges.owns(32, overlap), true);
});

test('empty uploads have no owner and leave existing ranges intact', () => {
    const ranges = new BufferRanges();
    const id = ranges.claim(0, 64);
    assert.equal(ranges.claim(32, 0), 0);
    assert.equal(ranges.owns(32, 0), false);
    assert.equal(ranges.owns(0, id), true);
});
