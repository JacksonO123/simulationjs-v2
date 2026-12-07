export type TextureOptions = {
    /** Supply known alpha usage to skip pixel readback for URL images. */
    alpha?: 'auto' | 'opaque' | 'blend';
    filter?: 'nearest' | 'linear';
    wrap?: 'repeat' | 'clamp';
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
    private readonly glResources = new Map<WebGL2RenderingContext, WebGLTexture>();
    private readonly gpuResources = new Map<
        GPUDevice,
        {
            texture: GPUTexture;
            view: GPUTextureView;
            sampler: GPUSampler;
        }
    >();
    private readonly filter: 'nearest' | 'linear';
    private readonly repeat: boolean;

    constructor(source: string | Source, options: TextureOptions = {}) {
        this.alpha = options.alpha ?? 'auto';
        this.filter = options.filter ?? 'linear';
        this.repeat = options.wrap === 'repeat';
        if (typeof source === 'string') {
            this.promise = this.load(source);
            // Rendering can use the fallback without observing the load promise.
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
        this.pixels = 'data' in source ? new Uint8Array(image.data)
            : new Uint8Array(image.data.buffer as ArrayBuffer, image.data.byteOffset, image.data.byteLength);
        if (this.alpha !== 'auto') { this.transparent = this.alpha === 'blend'; return; }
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

    getWebGLResource(gl: WebGL2RenderingContext) {
        let texture = this.glResources.get(gl);
        if (!texture) {
            if (!this.isReady()) throw new Error('Texture unavailable');
            texture = gl.createTexture();
            gl.bindTexture(gl.TEXTURE_2D, texture);
            if (this.image) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.image);
            else gl.texImage2D(
                gl.TEXTURE_2D,
                0,
                gl.RGBA,
                this.width,
                this.height,
                0,
                gl.RGBA,
                gl.UNSIGNED_BYTE,
                this.pixels!
            );
            const filter = this.filter === 'nearest' ? gl.NEAREST : gl.LINEAR;
            const wrap = this.repeat ? gl.REPEAT : gl.CLAMP_TO_EDGE;
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
            this.glResources.set(gl, texture);
        }
        return texture;
    }

    getWebGPUResource(device: GPUDevice) {
        let resource = this.gpuResources.get(device);
        if (!resource) {
            if (!this.isReady()) throw new Error('Texture unavailable');
            const size = { width: this.width, height: this.height };
            const texture = device.createTexture({
                size,
                format: 'rgba8unorm',
                usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | (this.image ? GPUTextureUsage.RENDER_ATTACHMENT : 0)
            });
            if (this.image) device.queue.copyExternalImageToTexture({ source: this.image }, { texture }, size);
            else device.queue.writeTexture(
                { texture },
                this.pixels!,
                { bytesPerRow: this.width * 4 },
                size
            );
            const addressMode = this.repeat ? 'repeat' : 'clamp-to-edge';
            const sampler = device.createSampler({
                minFilter: this.filter,
                magFilter: this.filter,
                addressModeU: addressMode,
                addressModeV: addressMode
            });
            resource = { texture, view: texture.createView(), sampler };
            this.gpuResources.set(device, resource);
        }
        return resource;
    }

    dispose() {
        this.disposed = true;
        this.image = null;
        this.pixels = null;
        for (const [gl, texture] of this.glResources) gl.deleteTexture(texture);
        for (const resource of this.gpuResources.values()) resource.texture.destroy();
        this.glResources.clear();
        this.gpuResources.clear();
    }
}

const whiteTextures = new WeakMap<GPUDevice | WebGL2RenderingContext, Texture>();

export function getWhiteTexture(context: GPUDevice | WebGL2RenderingContext) {
    let texture = whiteTextures.get(context);
    if (!texture) {
        texture = new Texture({
            width: 1,
            height: 1,
            data: new Uint8ClampedArray([255, 255, 255, 255])
        });
        whiteTextures.set(context, texture);
    }
    return texture;
}
