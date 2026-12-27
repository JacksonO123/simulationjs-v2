export type TextureOptions = {
    /** Supply known alpha usage to skip pixel readback for URL images. */
    alpha?: 'auto' | 'opaque' | 'blend';
    filter?: 'nearest' | 'linear';
    wrap?: 'repeat' | 'clamp';
};

export type TextureUploadData = {
    source: Uint8Array<ArrayBuffer> | HTMLImageElement;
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
    private image: HTMLImageElement | null = null;
    private readonly alpha: NonNullable<TextureOptions['alpha']>;
    private disposed = false;
    private transparent = false;
    private readonly promise: Promise<Texture>;
    private readonly disposeListeners = new Set<() => void>();
    private readonly filter: 'nearest' | 'linear';
    private readonly repeat: boolean;

    constructor(source: string | Source, options: TextureOptions = {}) {
        this.alpha = options.alpha ?? 'auto';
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
        if (this.alpha === 'auto') this.snapshot(image);
        else {
            this.image = image;
            this.width = image.naturalWidth;
            this.height = image.naturalHeight;
            this.transparent = this.alpha === 'blend';
        }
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
        // Canvas readback already produced private storage. Copy only caller-owned pixels.
        this.pixels =
            'data' in source
                ? new Uint8Array(image.data)
                : new Uint8Array(
                      image.data.buffer as ArrayBuffer,
                      image.data.byteOffset,
                      image.data.byteLength
                  );
        if (this.alpha !== 'auto') {
            this.transparent = this.alpha === 'blend';
            return;
        }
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
        return this.pixels !== null || this.image !== null;
    }
    isTransparent() {
        return this.isReady() && this.transparent;
    }

    getUploadData(): TextureUploadData {
        const source = this.pixels ?? this.image;
        if (!source) throw new Error('Texture unavailable');
        return {
            source,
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
        this.image = null;
        this.pixels = null;
        for (const listener of this.disposeListeners) listener();
        this.disposeListeners.clear();
    }
}
