export type TextureOptions = {
    filter?: 'nearest' | 'linear';
    wrap?: 'repeat' | 'clamp';
};

export type TextureUploadData = {
    pixels: Uint8Array<ArrayBuffer>;
    width: number;
    height: number;
    filter: 'nearest' | 'linear';
    repeat: boolean;
};

type Pixels = Pick<ImageData, 'width' | 'height' | 'data'>;
type Source = HTMLCanvasElement | HTMLImageElement | ImageBitmap | Pixels;

export class Texture {
    private pixels: Uint8Array<ArrayBuffer> | null = null;
    private width = 0;
    private height = 0;
    private disposed = false;
    private transparent = false;
    private readonly promise: Promise<Texture>;
    private readonly disposeListeners = new Set<() => void>();
    private readonly filter: 'nearest' | 'linear';
    private readonly repeat: boolean;

    constructor(source: string | Source, options: TextureOptions = {}) {
        this.filter = options.filter ?? 'linear';
        this.repeat = options.wrap === 'repeat';
        if (typeof source === 'string') {
            this.promise = this.load(source);
            void this.promise.catch(() => {});
        } else {
            this.snapshot(source);
            this.promise = Promise.resolve(this);
        }
    }

    static from(source: Source, options?: TextureOptions) {
        return new Texture(source, options);
    }

    private async load(url: string) {
        const image = new Image();
        image.crossOrigin = 'anonymous';
        image.src = url;
        await image.decode();
        if (this.disposed) throw new Error('Texture disposed during load');
        this.snapshot(image);
        return this;
    }

    private snapshot(source: Source) {
        let image: Pixels;
        if ('data' in source) {
            image = source;
        } else {
            const canvas = document.createElement('canvas');
            canvas.width = source instanceof HTMLImageElement ? source.naturalWidth : source.width;
            canvas.height =
                source instanceof HTMLImageElement ? source.naturalHeight : source.height;
            const ctx = canvas.getContext('2d');
            if (!ctx) throw new Error('Cannot read texture source');
            ctx.drawImage(source, 0, 0);
            image = ctx.getImageData(0, 0, canvas.width, canvas.height);
        }
        this.width = image.width;
        this.height = image.height;
        this.pixels = new Uint8Array(image.data);
        for (let i = 3; i < this.pixels.length; i += 4) {
            if (this.pixels[i] < 255) {
                this.transparent = true;
                break;
            }
        }
    }

    getPromise() {
        return this.promise;
    }
    isReady() {
        return this.pixels !== null;
    }
    isTransparent() {
        return this.isReady() && this.transparent;
    }

    getUploadData(): TextureUploadData {
        if (!this.pixels) throw new Error('Texture unavailable');
        return {
            pixels: this.pixels,
            width: this.width,
            height: this.height,
            filter: this.filter,
            repeat: this.repeat
        };
    }

    onDispose(listener: () => void) {
        this.disposeListeners.add(listener);
        return () => this.disposeListeners.delete(listener);
    }

    dispose() {
        this.disposed = true;
        this.pixels = null;
        for (const listener of this.disposeListeners) listener();
        this.disposeListeners.clear();
    }
}
