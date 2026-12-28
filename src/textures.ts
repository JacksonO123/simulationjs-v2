export type TextureOptions = {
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
    private source: TextureUploadData['source'] | null = null;
    private width = 0;
    private height = 0;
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

        if (this.alpha === 'auto') {
            this.snapshot(image);
        } else {
            this.setDimensions(image.naturalWidth, image.naturalHeight);
            this.source = image;
            this.transparent = this.alpha === 'blend';
        }

        return this;
    }

    private setDimensions(width: number, height: number) {
        if (
            !Number.isSafeInteger(width) ||
            !Number.isSafeInteger(height) ||
            width <= 0 ||
            height <= 0
        ) {
            throw new RangeError('Texture dimensions must be positive integers');
        }

        this.width = width;
        this.height = height;
    }

    private snapshot(source: Source) {
        if ('naturalWidth' in source) {
            this.setDimensions(source.naturalWidth, source.naturalHeight);
        } else {
            this.setDimensions(source.width, source.height);
        }

        if ('data' in source) {
            if (source.data.length !== this.width * this.height * 4) {
                throw new RangeError('Expected four RGBA bytes per texture pixel');
            }
            this.source = new Uint8Array(source.data);
        } else {
            const canvas = document.createElement('canvas');
            canvas.width = this.width;
            canvas.height = this.height;

            const ctx = canvas.getContext('2d');
            if (!ctx) throw new Error('Cannot read texture source');

            ctx.drawImage(source, 0, 0);
            const { data } = ctx.getImageData(0, 0, this.width, this.height);
            this.source = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
        }

        if (this.alpha !== 'auto') {
            this.transparent = this.alpha === 'blend';
            return;
        }

        for (let i = 3; i < this.source.length; i += 4) {
            if (this.source[i] < 255) {
                this.transparent = true;
                break;
            }
        }
    }

    getPromise() {
        return this.promise;
    }

    isReady() {
        return this.source !== null;
    }

    isTransparent() {
        return this.isReady() && this.transparent;
    }

    getUploadData(): TextureUploadData {
        const source = this.source;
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
        this.source = null;
        for (const listener of this.disposeListeners) listener();
        this.disposeListeners.clear();
    }
}
