import { MemoBuffer } from '../buffers/buffer.js';
import { logger } from '../globals.js';
import { SimulationElement3d } from '../graphics.js';
import { BackendType, SpecificShaderType, Vector2, Vector3, VertexBufferWriter } from '../types.js';

export abstract class SimJSShader {
    protected abstract buffers: MemoBuffer[];
    protected vertexBufferWriter: VertexBufferWriter;
    protected compatibleBackend: BackendType;
    protected bufferLength: number;
    protected initialized = false;

    constructor(compatibleBackend: BackendType, vertexBufferWriter: VertexBufferWriter) {
        this.bufferLength = 0;
        this.vertexBufferWriter = vertexBufferWriter;
        this.compatibleBackend = compatibleBackend;
    }

    abstract writeUniformBuffers(obj: SimulationElement3d): void;

    isInitialized() {
        return this.initialized;
    }

    setVertexInfo(
        element: SimulationElement3d,
        buffer: Float32Array,
        vertex: Vector3,
        vertexIndex: number,
        offset: number,
        uv?: Vector2
    ) {
        this.vertexBufferWriter(element, buffer, vertex, vertexIndex, offset, uv);
    }

    getCompatibleBackend() {
        return this.compatibleBackend;
    }

    compatibleWith(backendType: BackendType) {
        return this.compatibleBackend === backendType;
    }

    // returns number of floats (4 bytes)
    getBufferLength() {
        return this.bufferLength;
    }

    as<T extends BackendType>(type: T): SpecificShaderType<T> {
        if (this.compatibleBackend !== type) throw logger.error('Incompatible shader cast');
        return this as unknown as SpecificShaderType<T>;
    }
}

export const vertexUVOffset = 7; // xyz followed by rgba color position

export const defaultVertexBufferWriter: VertexBufferWriter = (
    el,
    buffer,
    vertex,
    vertexIndex,
    offset,
    packedUV
) => {
    const material = el.getMaterial();
    const geometry = el.getGeometry();
    const vertexColor = material.hasVertexColors()
        ? geometry.getVertexColor(vertexIndex, material.getVertexColors(), material.getColor())
        : material.getColor();
    buffer[offset] = vertex[0];
    buffer[offset + 1] = vertex[1];
    buffer[offset + 2] = vertex[2];
    buffer[offset + 3] = vertexColor.r / 255;
    buffer[offset + 4] = vertexColor.g / 255;
    buffer[offset + 5] = vertexColor.b / 255;
    buffer[offset + 6] = vertexColor.a;
    const uv = packedUV ?? geometry.getUV(vertexIndex);
    buffer[offset + vertexUVOffset] = uv?.[0] ?? 0;
    buffer[offset + vertexUVOffset + 1] = uv?.[1] ?? 0;
    buffer[offset + 9] = el.isInstanced || el.isInstance ? 1 : 0;
};

export const defaultVertexColorBufferWriter = defaultVertexBufferWriter;
