/** Identifies the last upload that owns each byte range of a packed buffer. */
export class BufferRanges {
    private ranges: { start: number; end: number }[] = [];
    private owners = new Map<number, number>();
    private nextId = 1;

    owns(start: number, id: number) {
        return this.owners.get(start) === id;
    }

    claim(start: number, size: number) {
        if (size === 0) return 0;

        const end = start + size;
        let low = 0;
        let high = this.ranges.length;

        while (low < high) {
            const mid = (low + high) >>> 1;
            if (this.ranges[mid].end <= start) {
                low = mid + 1;
            } else {
                high = mid;
            }
        }

        let next = low;
        while (next < this.ranges.length && this.ranges[next].start < end) {
            this.owners.delete(this.ranges[next++].start);
        }

        const id = this.nextId++;
        this.ranges.splice(low, next - low, { start, end });
        this.owners.set(start, id);

        return id;
    }
}
