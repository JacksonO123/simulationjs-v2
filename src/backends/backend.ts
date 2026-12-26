import { Texture, TextureUploadData } from '../textures.js';
import { logger } from '../globals.js';
import { SimulationElement3d } from '../graphics.js';
import { SimJSShader } from '../shaders/shader.js';
import { Simulation } from '../simulation.js';
import { BackendType, GPUBuffers, SpecificBackendType, Vector2 } from '../types.js';
import { color, Color } from '../utils.js';

export abstract class SimJsBackend<Resource = unknown> {
    private readonly whiteTexture = new Texture({
        width: 1,
        height: 1,
        data: new Uint8ClampedArray([255, 255, 255, 255])
    });
    private readonly textureResources = new Map<
        Texture,
        { resource: Resource; release: () => void }
    >();

    protected abstract createTextureResource(data: TextureUploadData): {
        resource: Resource;
        destroy: () => void;
    };

    getResourceForTexture(texture: Texture | null = null): Resource {
        const source = texture ?? this.whiteTexture;
        const cached = this.textureResources.get(source);
        if (cached) return cached.resource;

        const { resource, destroy } = this.createTextureResource(source.getUploadData());
        const release = () => {
            unsubscribe();
            this.textureResources.delete(source);
            destroy();
        };
        const unsubscribe = source.onDispose(release);
        this.textureResources.set(source, { resource, release });
        return resource;
    }

    protected releaseTextureResources() {
        for (const entry of this.textureResources.values()) entry.release();
    }

    protected sim: Simulation;
    protected type: BackendType;
    protected abstract buffers: GPUBuffers<unknown> | null;
    protected clearColor: Color = color();

    constructor(sim: Simulation, type: BackendType) {
        this.sim = sim;
        this.type = type;
    }

    getBackendType() {
        return this.type;
    }

    abstract init(canvas: HTMLCanvasElement): Promise<void>;
    abstract isInitialized(): boolean;
    abstract renderStart(canvas: HTMLCanvasElement): void;
    abstract updateTextures(screenSize: Vector2): void;
    abstract preRender(scene: SimulationElement3d[]): void;
    abstract finishRender(): void;
    abstract draw(
        obj: SimulationElement3d,

        vertexCallOffset: number,
        vertexCallBuffer: Float32Array,

        indexOffset: number,
        indices: Uint32Array
    ): void;
    abstract initShader(shaders: SimJSShader): void;
    abstract destroy(): void;
    abstract onClearColorChange(): void;

    setClearColor(color: Color) {
        this.clearColor = color;
        this.onClearColorChange();
    }

    as<T extends BackendType>(type: T): SpecificBackendType<T> {
        if (this.type !== type) throw logger.error('Incompatible backend cast');
        return this as unknown as SpecificBackendType<T>;
    }
}
