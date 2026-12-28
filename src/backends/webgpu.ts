import type { Texture, TextureUploadData } from '../textures.js';
import { BufferRanges } from '../buffers/ranges.js';
import { WebGPUMemoBuffer } from '../buffers/webgpu.js';
import { logger } from '../globals.js';
import { Instance, SimulationElement3d } from '../graphics.js';
import {
    buildDepthTexture,
    buildMultisampleTexture,
    getVertexAndIndexSize
} from '../internalUtils.js';
import { SimJSShader } from '../shaders/shader.js';
import {
    defaultWebGPUShader,
    defaultWebGPUVertexColorShader,
    SimJSWebGPUShader
} from '../shaders/webgpu.js';
import { Simulation } from '../simulation.js';
import { GPUBuffers, SimulationElementInfo, Vector2 } from '../types.js';
import { SimJsBackend } from './backend.js';

export class WebGPUBackend extends SimJsBackend<{
    texture: GPUTexture;
    view: GPUTextureView;
    sampler: GPUSampler;
}> {
    private initGeneration = 0;
    private device: GPUDevice | null = null;
    private ctx: GPUCanvasContext | null = null;
    private renderPassDescriptor: GPURenderPassDescriptor | null = null;
    private multisampleTexture: GPUTexture | null = null;
    private depthTexture: GPUTexture | null = null;
    private passEncoder: GPURenderPassEncoder | null = null;
    private commandEncoder: GPUCommandEncoder | null = null;
    private currentTexture: GPUTexture | null = null;
    private multisampleView: GPUTextureView | null = null;
    private multisampleViewTexture: GPUTexture | null = null;
    private canvasTextureView: GPUTextureView | null = null;
    private canvasTextureViewTexture: GPUTexture | null = null;
    private vertexRanges = new BufferRanges();
    private indexRanges = new BufferRanges();
    private drawCache = new WeakMap<
        SimulationElement3d,
        {
            vertexOwnerId: number;
            indexOwnerId: number;
            vertexVersion: number;
            vertexOffset: number;
            vertexGen: number;
            indexArray: Uint32Array;
            indexOffset: number;
            indexGen: number;
            source: Texture | null;
            target: Texture | null;
            shader: SimJSWebGPUShader;
            bindGroups: GPUBindGroup[];
            uniformBuffer: GPUBuffer | null;
            instanceBuffer: GPUBuffer | null;
        }
    >();
    protected buffers: GPUBuffers<'webgpu'> | null = null;

    constructor(sim: Simulation) {
        super(sim, 'webgpu');
    }

    getDeviceOrError() {
        if (!this.device) throw logger.error('Backend not initialized');
        return this.device;
    }

    getCurrentTextureView() {
        return this.currentTexture;
    }

    async init(canvas: HTMLCanvasElement) {
        const generation = ++this.initGeneration;
        const adapter = await navigator.gpu.requestAdapter();
        if (generation !== this.initGeneration) return;
        if (!adapter) throw logger.error('Adapter is null');

        const context = canvas.getContext('webgpu');
        if (!context) throw logger.error('Context is null');

        const device = await adapter.requestDevice();
        if (generation !== this.initGeneration) {
            device.destroy();
            return;
        }
        this.device = device;
        this.ctx = context;

        const presentationFormat = navigator.gpu.getPreferredCanvasFormat();

        this.ctx.configure({
            device: this.device,
            format: presentationFormat,
            alphaMode: 'opaque'
        });

        this.buffers = {
            gpuVertexCallBuffer: new WebGPUMemoBuffer(
                this.device,
                GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
                0
            ),
            gpuIndexBuffer: new WebGPUMemoBuffer(
                this.device,
                GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
                0
            )
        };

        this.initShader(defaultWebGPUShader);
        this.initShader(defaultWebGPUVertexColorShader);
    }

    isInitialized() {
        return this.ctx !== null;
    }

    renderStart(canvas: HTMLCanvasElement) {
        if (!this.device || !this.ctx) throw logger.error('Invalid render start state');

        const colorAttachment: GPURenderPassColorAttachment = {
            // @ts-expect-error The canvas texture view is assigned in preRender.
            view: undefined, // Assigned later

            clearValue: this.clearColor.toObject(),
            loadOp: 'clear',
            storeOp: 'store'
        };

        this.multisampleTexture = buildMultisampleTexture(
            this.device,
            this.ctx,
            canvas.width,
            canvas.height
        );
        this.depthTexture = buildDepthTexture(this.device, canvas.width, canvas.height);

        this.renderPassDescriptor = {
            colorAttachments: [colorAttachment],
            depthStencilAttachment: {
                view: this.depthTexture.createView(),
                depthClearValue: 1.0,
                depthLoadOp: 'clear',
                depthStoreOp: 'store'
            }
        };
    }

    protected createTextureResource(data: TextureUploadData) {
        const device = this.device;
        if (!device) throw logger.error('WebGPU device is null');
        const size = { width: data.width, height: data.height };
        const texture = device.createTexture({
            size,
            format: 'rgba8unorm',
            usage:
                GPUTextureUsage.TEXTURE_BINDING |
                GPUTextureUsage.COPY_DST |
                (data.source instanceof Uint8Array ? 0 : GPUTextureUsage.RENDER_ATTACHMENT)
        });
        try {
            if (data.source instanceof Uint8Array) {
                device.queue.writeTexture(
                    { texture },
                    data.source,
                    { bytesPerRow: data.width * 4 },
                    size
                );
            } else {
                device.queue.copyExternalImageToTexture({ source: data.source }, { texture }, size);
            }
            const addressMode = data.repeat ? 'repeat' : 'clamp-to-edge';
            const sampler = device.createSampler({
                minFilter: data.filter,
                magFilter: data.filter,
                addressModeU: addressMode,
                addressModeV: addressMode
            });
            return {
                resource: { texture, view: texture.createView(), sampler },
                destroy: () => texture.destroy()
            };
        } catch (error) {
            texture.destroy();
            throw error;
        }
    }

    destroy() {
        this.initGeneration++;
        this.releaseTextureResources();
        this.multisampleTexture?.destroy();
        this.depthTexture?.destroy();
        this.buffers?.gpuVertexCallBuffer.destroy();
        this.buffers?.gpuIndexBuffer.destroy();
        this.ctx?.unconfigure();
        this.device?.destroy();
        this.device = null;
        this.ctx = null;
        this.buffers = null;
        this.multisampleTexture = null;
        this.depthTexture = null;
        this.renderPassDescriptor = null;
        this.passEncoder = null;
        this.commandEncoder = null;
        this.currentTexture = null;
        this.multisampleView = null;
        this.multisampleViewTexture = null;
        this.canvasTextureView = null;
        this.canvasTextureViewTexture = null;
    }

    updateTextures(screenSize: Vector2) {
        if (!this.device || !this.ctx || !this.renderPassDescriptor) {
            throw logger.error('Invalid update texture state');
        }

        this.multisampleTexture?.destroy();
        this.depthTexture?.destroy();
        this.multisampleTexture = buildMultisampleTexture(
            this.device,
            this.ctx,
            screenSize[0],
            screenSize[1]
        );
        this.depthTexture = buildDepthTexture(this.device, screenSize[0], screenSize[1]);

        this.renderPassDescriptor.depthStencilAttachment!.view = this.depthTexture.createView();
    }

    preRender(scene: SimulationElement3d[]) {
        if (!this.renderPassDescriptor || !this.ctx || !this.multisampleTexture || !this.device) {
            throw logger.error('Invalid prerender state');
        }

        const colorAttachments = this.renderPassDescriptor
            .colorAttachments as GPURenderPassColorAttachment[];
        const attachment = colorAttachments[0] as GPURenderPassColorAttachment;

        if (this.multisampleViewTexture !== this.multisampleTexture) {
            this.multisampleView = this.multisampleTexture.createView();
            this.multisampleViewTexture = this.multisampleTexture;
        }
        attachment.view = this.multisampleView!;

        const canvasTexture = this.ctx.getCurrentTexture();
        this.currentTexture = canvasTexture;
        if (this.canvasTextureViewTexture !== canvasTexture) {
            this.canvasTextureView = canvasTexture.createView();
            this.canvasTextureViewTexture = canvasTexture;
        }
        attachment.resolveTarget = this.canvasTextureView!;

        this.commandEncoder = this.device.createCommandEncoder();
        this.passEncoder = this.commandEncoder.beginRenderPass(this.renderPassDescriptor);

        const [totalVerticesSize, totalIndexSize] = getVertexAndIndexSize(scene);
        this.buffers!.gpuVertexCallBuffer.ensureCapacity(totalVerticesSize * 4);
        this.buffers!.gpuIndexBuffer.ensureCapacity(totalIndexSize * 4);
    }

    finishRender() {
        this.passEncoder!.end();
        this.device!.queue.submit([this.commandEncoder!.finish()]);
    }

    draw(
        obj: SimulationElement3d,

        vertexCallOffset: number,
        vertexCallBuffer: Float32Array,

        indexOffset: number,
        indices: Uint32Array
    ) {
        if (!this.device || !this.buffers || !this.passEncoder) {
            throw logger.error('Invalid draw state');
        }

        const vertexVersion = obj.getVertexCacheVersion();
        const vertexGen = this.buffers.gpuVertexCallBuffer.getGeneration();
        const indexGen = this.buffers.gpuIndexBuffer.getGeneration();
        const cached = this.drawCache.get(obj);

        let vertexOwnerId = cached?.vertexOwnerId ?? 0;
        let indexOwnerId = cached?.indexOwnerId ?? 0;
        if (
            !cached ||
            !this.vertexRanges.owns(vertexCallOffset, vertexOwnerId) ||
            cached.vertexVersion !== vertexVersion ||
            cached.vertexOffset !== vertexCallOffset ||
            cached.vertexGen !== vertexGen
        ) {
            vertexOwnerId = this.vertexRanges.claim(vertexCallOffset, vertexCallBuffer.byteLength);
            this.device.queue.writeBuffer(
                this.buffers.gpuVertexCallBuffer.getBuffer(),
                vertexCallOffset,
                vertexCallBuffer.buffer,
                vertexCallBuffer.byteOffset,
                vertexCallBuffer.byteLength
            );
        }

        if (
            !cached ||
            !this.indexRanges.owns(indexOffset, indexOwnerId) ||
            cached.indexArray !== indices ||
            cached.indexOffset !== indexOffset ||
            cached.indexGen !== indexGen
        ) {
            indexOwnerId = this.indexRanges.claim(indexOffset, indices.byteLength);
            this.device.queue.writeBuffer(
                this.buffers.gpuIndexBuffer.getBuffer(),
                indexOffset,
                indices.buffer,
                indices.byteOffset,
                indices.byteLength
            );
        }

        this.passEncoder.setVertexBuffer(
            0,
            this.buffers.gpuVertexCallBuffer.getBuffer(),
            vertexCallOffset,
            vertexCallBuffer.byteLength
        );
        this.passEncoder.setIndexBuffer(
            this.buffers.gpuIndexBuffer.getBuffer(),
            'uint32',
            indexOffset,
            indices.byteLength
        );

        this.passEncoder.setPipeline(this.getPipeline(obj));

        const shader = obj.getShaderOrError().as('webgpu');
        shader.writeUniformBuffers(obj, this.device);
        const uniformBuffer = obj.getUniformBuffer() as WebGPUMemoBuffer | null;
        const uniformGpuBuffer = uniformBuffer ? uniformBuffer.getBuffer() : null;
        const instanceBuffer = obj.isInstance
            ? ((obj as Instance<SimulationElement3d>)
                  .getInstanceGpuBuffer()
                  ?.as('webgpu')
                  .getBuffer() ?? null)
            : null;
        const source = obj.getMaterial().getReadyTexture();
        const target = obj.getTransitionMaterial()?.getReadyTexture() ?? null;
        const bindGroups =
            cached &&
            cached.source === source &&
            cached.target === target &&
            cached.shader === shader &&
            cached.uniformBuffer === uniformGpuBuffer &&
            cached.instanceBuffer === instanceBuffer
                ? cached.bindGroups
                : shader.getBindGroups(this.sim, this.device, obj);
        for (let i = 0; i < bindGroups.length; i++) {
            this.passEncoder.setBindGroup(i, bindGroups[i]);
        }

        this.drawCache.set(obj, {
            vertexOwnerId,
            indexOwnerId,
            vertexVersion,
            vertexOffset: vertexCallOffset,
            vertexGen,
            indexArray: indices,
            indexOffset,
            indexGen,
            source,
            target,
            shader,
            bindGroups,
            uniformBuffer: uniformGpuBuffer,
            instanceBuffer
        });

        const instances = obj.isInstance
            ? (obj as Instance<SimulationElement3d>).getInstanceCount()
            : 1;
        this.passEncoder.drawIndexed(indices.length, instances);
    }

    initShader(shader: SimJSShader) {
        if (!this.device) throw logger.error('WebGPU device is null');

        const webGPUShader = shader.as('webgpu');
        webGPUShader.init(this.device);
    }

    onClearColorChange() {
        if (!this.renderPassDescriptor) return;
        const colorAttachments = this.renderPassDescriptor
            .colorAttachments as GPURenderPassColorAttachment[];
        colorAttachments[0].clearValue = this.clearColor.toObject();
    }

    private getPipeline(obj: SimulationElement3d) {
        if (!this.device) throw logger.error('Backend not initialized');

        const objInfo = obj.getObjectInfo();
        return pipelineCache.getPipeline(
            this.sim,
            this.device,
            objInfo,
            obj.getShaderOrError().as('webgpu')
        );
    }
}

export class PipelineCache {
    private devices = new WeakMap<
        GPUDevice,
        WeakMap<SimJSWebGPUShader, Map<string, GPURenderPipeline>>
    >();

    getPipeline(sim: Simulation, device: GPUDevice, info: string, shader: SimJSWebGPUShader) {
        let shaders = this.devices.get(device);
        if (!shaders) this.devices.set(device, (shaders = new WeakMap()));
        let pipelines = shaders.get(shader);
        if (!pipelines) shaders.set(shader, (pipelines = new Map()));
        const res = pipelines.get(info);
        if (res) return res;

        const pipeline = createPipeline(sim, device, info, shader);
        pipelines.set(info, pipeline);
        return pipeline;
    }
}

export const pipelineCache = new PipelineCache();

function createPipeline(
    sim: Simulation,
    device: GPUDevice,
    info: string,
    shader: SimJSWebGPUShader
) {
    const shaderModule = shader.getModule(device);
    const presentationFormat = navigator.gpu.getPreferredCanvasFormat();
    const infoObj: SimulationElementInfo = JSON.parse(info);

    return device.createRenderPipeline({
        layout: device.createPipelineLayout({
            bindGroupLayouts: shader.getBindGroupLayouts(sim)
        }),
        vertex: {
            module: shaderModule,
            entryPoint: shader.getVertexMain(),
            buffers: [shader.getVertexBuffers()]
        },
        fragment: {
            module: shaderModule,
            entryPoint: shader.getFragmentMain(),
            targets: [
                {
                    format: presentationFormat,
                    blend: {
                        color: {
                            srcFactor: 'src-alpha',
                            dstFactor: 'one-minus-src-alpha'
                        },
                        alpha: {
                            srcFactor: 'src-alpha',
                            dstFactor: 'one-minus-src-alpha'
                        }
                    }
                }
            ]
        },
        primitive: {
            topology: infoObj.topology,
            stripIndexFormat: infoObj.topology.endsWith('strip') ? 'uint32' : undefined,
            cullMode: infoObj.cullMode
        },
        multisample: {
            count: 4
        },
        depthStencil: {
            depthWriteEnabled: !infoObj.transparent,
            depthCompare: 'less',
            format: 'depth24plus'
        }
    });
}
