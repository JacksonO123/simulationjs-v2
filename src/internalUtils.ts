import { mat4, vec3 } from 'wgpu-matrix';
import { Mat4, Vector3 } from './types.js';
import { cloneBuf, transitionValues, vector3 } from './utils.js';
import { Camera, Simulation } from './simulation.js';
import { settings } from './settings.js';
import { SimulationElement3d } from './graphics.js';
import { logger } from './globals.js';

export class Float32ArrayCache {
    private vertices: Float32Array;
    private hasUpdated = true;
    private version = 0;

    constructor() {
        this.vertices = new Float32Array();
    }

    setCache(vertices: Float32Array | number[]) {
        this.vertices = Array.isArray(vertices) ? new Float32Array(vertices) : vertices;
        this.hasUpdated = false;
        this.version++;
    }

    getCache() {
        return this.vertices;
    }

    getVersion() {
        return this.version;
    }

    updated() {
        this.hasUpdated = true;
    }

    shouldUpdate() {
        return this.hasUpdated;
    }

    getVertexCount(stride = 1) {
        return this.vertices.length / stride;
    }
}

export class CachedArray<T> {
    length: number;
    private data: T[];

    constructor() {
        this.length = 0;
        this.data = [];
    }

    add(index: T) {
        if (this.length < this.data.length) {
            this.data[this.length] = index;
        } else {
            this.data.push(index);
        }

        this.length++;
    }

    reset() {
        this.length = 0;
    }

    clearCache() {
        this.reset();
        this.data = [];
    }

    getArray() {
        return this.data;
    }
}

export const updateProjectionMatrix = (mat: Mat4, aspectRatio: number, zNear = 1, zFar = 500) => {
    const fov = Math.PI / 4;
    return mat4.perspective(fov, aspectRatio, zNear, zFar, mat);
};

export const updateWorldProjectionMatrix = (camera: Camera, worldProjMat: Mat4, projMat: Mat4) => {
    mat4.identity(worldProjMat);

    const camPos = cloneBuf(camera.getPos());
    const rotation = camera.getRotation();

    vec3.negate(camPos, camPos);

    mat4.rotateZ(worldProjMat, rotation[2], worldProjMat);
    mat4.rotateY(worldProjMat, rotation[1], worldProjMat);
    mat4.rotateX(worldProjMat, rotation[0], worldProjMat);
    mat4.translate(worldProjMat, camPos, worldProjMat);
    mat4.multiply(projMat, worldProjMat, worldProjMat);
};

export const updateOrthoProjectionMatrix = (mat: Mat4, screenSize: [number, number]) => {
    return mat4.ortho(0, screenSize[0], 0, screenSize[1], 0, 100, mat) as Float32Array;
};

export const buildDepthTexture = (device: GPUDevice, width: number, height: number) => {
    return device.createTexture({
        size: [width, height],
        format: 'depth24plus',
        usage: GPUTextureUsage.RENDER_ATTACHMENT,
        sampleCount: 4
    });
};

export const buildMultisampleTexture = (
    device: GPUDevice,
    ctx: GPUCanvasContext,
    width: number,
    height: number
) => {
    return device.createTexture({
        size: [width, height],
        format: ctx.getCurrentTexture().format,
        usage: GPUTextureUsage.RENDER_ATTACHMENT,
        sampleCount: 4
    });
};

// optimized for speed, depending on orientation of vertices as input, shape may not be preserved
export function lossyTriangulate<T>(vertices: T[]) {
    const res: (readonly [T, T, T])[] = [];

    let facingRight = true;
    let rightOffset = 0;
    let leftOffset = 0;

    while (rightOffset < vertices.length - leftOffset - 2) {
        if (facingRight) {
            const triangle = [
                vertices[rightOffset],
                vertices[rightOffset + 1],
                vertices[vertices.length - leftOffset - 1]
            ] as const;
            res.push(triangle);

            rightOffset++;
        } else {
            const triangle = [
                vertices[rightOffset],
                vertices[vertices.length - leftOffset - 1],
                vertices[vertices.length - leftOffset - 2]
            ] as const;
            res.push(triangle);

            leftOffset++;
        }

        facingRight = !facingRight;
    }

    return res;
}

export function lossyTriangulateStrip<T>(vertices: T[]) {
    if (vertices.length === 0) return [];

    const res: T[] = [];

    let upper = vertices.length - 1;
    let lower = 0;
    let onLower = true;

    while (upper > lower) {
        if (onLower) {
            res.push(vertices[lower]);
            lower++;
        } else {
            res.push(vertices[upper]);
            upper--;
        }

        onLower = !onLower;
    }

    res.push(vertices[upper]);

    return res;
}

export function createIndexArray(length: number) {
    return Array(length)
        .fill(0)
        .map((_, index) => index);
}

export function triangulateWireFrameOrder(len: number) {
    const order = Array(len)
        .fill(0)
        .map((_, index) => index);

    let front = 0;
    let back = len - 1;

    while (front < back) {
        order.push(front, back);

        front++;
        back--;
    }

    return order;
}

export function getVertexAndIndexSize(scene: SimulationElement3d[]) {
    let vertexSize = 0;
    let indexSize = 0;

    for (let i = 0; i < scene.length; i++) {
        const obj = scene[i];
        vertexSize += obj.getTreeVertexCount() * obj.getShaderOrError().getBufferLength();
        indexSize += obj.getIndexCount();
    }

    return [vertexSize, indexSize] as const;
}

export function internalTransitionValues(
    onFrame: (deltaT: number, t: number, total: number) => void,
    adjustment: () => void,
    transitionLength: number,
    func?: (n: number) => number
): Promise<void> {
    const newAdjustment = () => {
        if (settings.transformAdjustments) adjustment();
    };
    return transitionValues(onFrame, newAdjustment, transitionLength, func);
}

export function posTo2dScreen(camera: Camera, pos: Vector3, dst?: Vector3) {
    const buf = dst !== undefined ? dst : vector3();
    buf[0] = pos[0];
    buf[1] = camera.getScreenSize()[1] + pos[1];
    buf[2] = pos[2];
    return buf;
}

export function addToScene(sim: Simulation, el: SimulationElement3d, id?: string) {
    const scene = sim.getScene();

    if (el instanceof SimulationElement3d) {
        if (id) el.setId(id);
        scene.unshift(el);
        if (el.getParentSim() === null) {
            el.onAddToScene(sim);
        }
    } else {
        throw logger.error('Cannot add invalid SimulationElement');
    }
}

export function removeSceneObj(
    scene: SimulationElement3d[],
    el: SimulationElement3d,
    soft = false
) {
    for (let i = 0; i < scene.length; i++) {
        if (scene[i] === el) {
            if (soft) {
                scene[i].softDelete();
            } else {
                scene[i].delete();
            }
            scene.splice(i, 1);
            break;
        }
    }
}

export function removeSceneId(scene: SimulationElement3d[], id: string, soft = false) {
    for (let i = 0; i < scene.length; i++) {
        if (scene[i].getId() === id) {
            if (soft) {
                scene[i].softDelete();
            } else {
                scene[i].delete();
            }
            scene.splice(i, 1);
            break;
        }
    }
}
