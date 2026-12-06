/** Identifies the last upload that owns each byte range of a packed buffer. */
export class BufferRanges {
    private ranges: { start: number; end: number; token: object }[] = [];
    private owners = new Map<number, object>();

    owns(start: number, token: object) {
        return this.owners.get(start) === token;
    }

    claim(start: number, size: number) {
        const end = start + size;
        let low = 0;
        let high = this.ranges.length;
        while (low < high) {
            const mid = (low + high) >>> 1;
            if (this.ranges[mid].end <= start) low = mid + 1;
            else high = mid;
        }
        let next = low;
        while (next < this.ranges.length && this.ranges[next].start < end) {
            this.owners.delete(this.ranges[next++].start);
        }
        const token = {};
        if (size) {
            this.ranges.splice(low, next - low, { start, end, token });
            this.owners.set(start, token);
        }
        return token;
    }
}
