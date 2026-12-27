import { vec3, mat4, vec2 } from 'wgpu-matrix';
import type { Vector2, Vector3, LerpFunc, Mat4, BackendType, Vector4 } from './types.js';
import {
    Vertex,
    cloneBuf,
    vector2,
    vector3,
    Color,
    vector2FromVector3,
    matrix4,
    vector3FromVector2,
    distance2d,
    transitionValues,
    interpolateColors
} from './utils.js';
import {
    BlankGeometry,
    CircleGeometry,
    CubeGeometry,
    type TextureLayout,
    Geometry,
    Line2dGeometry,
    Line3dGeometry,
    PlaneGeometry,
    PolygonGeometry,
    Spline2dGeometry,
    OutlineCircleGeometry,
    SquareGeometry,
    TraceLinesGeometry as TraceLinesGeometry
} from './geometry.js';
import { Float32ArrayCache, internalTransitionValues, posTo2dScreen } from './internalUtils.js';
import { globalInfo, logger } from './globals.js';
import { SimJSShader } from './shaders/shader.js';
import type { Texture } from './textures.js';
import type { TextureAssignment } from './materials.js';
import { BasicMaterial, Material, VertexColorMaterial } from './materials.js';
import { MemoBuffer } from './buffers/buffer.js';
import {
    getDefaultShaderForBackend,
    getDefaultVertexColorShaderForBackend
} from './shaders/utils.js';
import { Simulation } from './simulation.js';
import { mat4ByteLength } from './constants.js';

const SIM_ELEMENT_3D_NOT_INIT_ERROR = 'SimulationElement3d is not initialized';

class TransformCache {
    matrix = matrix4();
    position = vector3();
    rotation = vector3();
    version = 0;
    parentVersion = -1;
    parent: SimulationElement3d | null = null;
    stamp: number | null = null;
    screenHeight = 0;
}

export abstract class SimulationElement3d {
    protected sim: Simulation | null = null;
    private children: SimulationElement3d[];
    protected id: string | null;
    protected shader: SimJSShader | null = null;
    protected material: Material;
    protected cullMode: GPUCullMode;
    protected parent: SimulationElement3d | null;
    protected centerOffset: Vector3;
    protected pos: Vector3;
    protected abstract geometry: Geometry<object>;
    protected wireframe: boolean;
    private cachedColorRevision = -1;
    private cachedTextureLayout: TextureLayout | null = null;
    protected vertexCache: Float32ArrayCache;
    protected rotation: Vector3;
    protected modelMatrix: Mat4;
    protected uniformBuffer: MemoBuffer | null = null;
    protected objectAlpha = 1;
    indexBufferCache: { cache: Uint32Array; source: readonly number[] } | null = null;
    screenPosScratch: Vector3;
    negatedCenterOffset: Vector3;
    negatedCenterOffsetValid = false;
    isInstance = false;
    isInstanced = false;
    is3d = true;
    isEmpty = false;
    private nextMaterial: Material | null = null;
    private materialMix = 0;
    private transforms = new Map<boolean, TransformCache>();

    constructor(pos: Vector3, rotation: Vector3, color = globalInfo.getDefaultColor()) {
        this.pos = pos;
        this.centerOffset = vector3();
        this.vertexCache = new Float32ArrayCache();
        this.wireframe = false;
        this.rotation = cloneBuf(rotation);
        this.children = [];
        this.modelMatrix = matrix4();
        this.screenPosScratch = vector3();
        this.negatedCenterOffset = vector3();
        this.parent = null;
        this.material = new BasicMaterial(color);
        this.cullMode = 'none';
        this.id = null;
    }

    onAddToScene(
        sim: Simulation,
        backendSpecificShaderFetchFn: (
            type: BackendType
        ) => SimJSShader = getDefaultShaderForBackend
    ) {
        this.sim = sim;
        const backend = sim.getBackend().getBackendType();
        this.assignShader(backendSpecificShaderFetchFn(backend));

        for (let i = 0; i < this.children.length; i++) {
            if (this.children[i].getParentSim() !== sim) {
                this.children[i].onAddToScene(sim, backendSpecificShaderFetchFn);
            }
        }
    }

    getParentSim() {
        return this.sim;
    }

    getParentSimOrError() {
        if (!this.sim) throw logger.error(SIM_ELEMENT_3D_NOT_INIT_ERROR);
        return this.sim;
    }

    isOnCanvas() {
        return this.sim !== null;
    }

    delete() {
        this.uniformBuffer?.destroy();
        this.uniformBuffer = null;
        this.sim = null;

        for (let i = 0; i < this.children.length; i++) {
            this.children[i].delete();
        }
    }

    softDelete() {
        this.sim = null;

        for (let i = 0; i < this.children.length; i++) {
            this.children[i].softDelete();
        }
    }

    setUniformBuffer(buffer: MemoBuffer) {
        this.uniformBuffer = buffer;
    }

    getUniformBuffer() {
        return this.uniformBuffer;
    }

    setObjectAlpha(alpha: number) {
        this.objectAlpha = alpha;
    }

    getObjectAlpha() {
        return this.objectAlpha;
    }

    emptyShallow() {
        for (const child of this.children) {
            child.parent = null;
            child.softDelete();
        }
        this.children = [];
    }

    empty() {
        for (let i = 0; i < this.children.length; i++) {
            this.children[i].empty();
        }

        this.emptyShallow();
    }

    getId() {
        return this.id;
    }

    setId(id: string) {
        this.id = id;
    }

    getColor() {
        return this.material.getColor();
    }

    private validateChild(el: SimulationElement3d) {
        if (el === this) throw new Error('Scene hierarchy cycle');
        for (let node = this.parent; node; node = node.parent) {
            if (node === el) throw new Error('Scene hierarchy cycle');
        }
    }

    add(el: SimulationElement3d, id?: string) {
        this.validateChild(el);

        if (id) el.setId(id);
        if (el.parent === this) return;

        el.parent?.remove(el);
        el.sim?.remove(el, true);

        this.children.push(el);

        el.parent = this;
        if (this.sim && el.sim !== this.sim) el.onAddToScene(this.sim);
    }

    remove(el: SimulationElement3d) {
        const index = this.children.indexOf(el);
        if (index < 0) return;
        this.children.splice(index, 1);
        el.parent = null;
        el.softDelete();
    }

    removeId(id: string) {
        const child = this.children.find((el) => el.getId() === id);
        if (child) this.remove(child);
    }

    getChildren() {
        return this.children.slice();
    }

    setChildren(elements: SimulationElement3d[]) {
        const next = [...new Set(elements)];
        for (const child of next) this.validateChild(child);
        this.emptyShallow();
        for (const el of next) this.add(el);
    }

    getChildrenInfos() {
        return this.children;
    }

    hasChildren() {
        return this.children.length > 0;
    }

    setParent(parent: SimulationElement3d | null) {
        if (parent) parent.add(this);
        else this.parent?.remove(this);
    }

    getParent() {
        return this.parent;
    }

    getCullMode() {
        return this.cullMode;
    }

    setCullMode(mode: GPUCullMode) {
        this.cullMode = mode;
    }

    subDivideTo(limit: number) {
        this.geometry.setSubdivisions(Infinity, limit);
        this.vertexCache.updated();
        this.geometry.compute();
    }

    /// may have unexpected behavior for 3d shapes
    setSubdivisions(divisions: number, vertexLimit?: number) {
        this.geometry.setSubdivisions(divisions, vertexLimit);
        this.vertexCache.updated();
        this.geometry.compute();
        this.geometry.triangulate();
    }

    clearSubdivisions() {
        this.geometry.clearSubdivisions();
        this.vertexCache.updated();
        this.geometry.compute();
        this.geometry.triangulate();
    }

    setSubdivisionVertexLimit(limit: number) {
        this.geometry.setSubdivisionVertexLimit(limit);
        this.vertexCache.updated();
        this.geometry.compute();
    }

    clearSubdivisionVertexLimit() {
        this.geometry.clearSubdivisionVertexLimit();
        this.vertexCache.updated();
        this.geometry.compute();
    }

    setCenterOffset(offset: Vector3) {
        this.centerOffset = offset;
        this.negatedCenterOffsetValid = false;
    }

    getShader() {
        return this.shader;
    }

    getShaderOrError() {
        if (!this.shader) throw logger.error(SIM_ELEMENT_3D_NOT_INIT_ERROR);
        return this.shader;
    }

    setShader(shader: SimJSShader) {
        if (!this.sim) throw logger.error(SIM_ELEMENT_3D_NOT_INIT_ERROR);

        if (!shader.isInitialized()) {
            this.sim.scheduleShaderInit(shader);
        }

        this.assignShader(shader);
    }

    private assignShader(shader: SimJSShader) {
        if (this.shader === shader) return;
        this.shader = shader;
        this.vertexCache.updated();
    }

    resetCenterOffset() {
        this.centerOffset[0] = 0;
        this.centerOffset[1] = 0;
        this.centerOffset[2] = 0;
        this.negatedCenterOffsetValid = false;
    }

    getWorldCenter(out: Vector3) {
        this.refreshGeometry();
        return vec3.transformMat4(this.geometry.getBoundsCenter(), this.getModelMatrix(), out);
    }

    getModelMatrix() {
        this.updateModelMatrix3d();
        return this.modelMatrix;
    }

    isTransparent() {
        if (this.objectAlpha < 1) return true;
        if (this.material.hasVertexColors() || this.nextMaterial?.hasVertexColors()) {
            this.refreshGeometry();
        }
        const count = this.getGeometry().getOriginalVertexCount();
        return this.material.isTransparent(count) || !!this.nextMaterial?.isTransparent(count);
    }

    getObjectInfo() {
        const topologyString = this.isWireframe()
            ? 'line-strip'
            : 'triangle-' + this.getGeometryTopology();
        return `{ "topology": "${topologyString}", "transparent": ${this.isTransparent()}, "cullMode": "${this.cullMode}" }`;
    }

    private inheritedTransform(screen: boolean, stamp: number | null): TransformCache {
        let state = this.transforms.get(screen);
        if (!state) {
            state = new TransformCache();
            this.transforms.set(screen, state);
        }

        if (stamp !== null && state.stamp === stamp) return state;
        const parent = this.parent?.inheritedTransform(screen, stamp);
        const height = !parent && screen ? (this.sim?.getCamera().getScreenSize()[1] ?? 0) : 0;

        if (
            !state.version ||
            state.parent !== this.parent ||
            state.parentVersion !== (parent?.version ?? 0) ||
            !vec3.equals(state.position, this.pos) ||
            !vec3.equals(state.rotation, this.rotation) ||
            state.screenHeight !== height
        ) {
            const matrix = state.matrix;
            if (parent) {
                matrix.set(parent.matrix);
            } else {
                mat4.identity(matrix);
            }

            state.position.set(this.pos);
            state.rotation.set(this.rotation);
            mat4.translate(matrix, this.pos, matrix);

            // 13 for y translation in matrix
            if (height) matrix[13] += height;

            mat4.rotateZ(matrix, this.rotation[2], matrix);
            if (!screen) {
                mat4.rotateY(matrix, this.rotation[1], matrix);
                mat4.rotateX(matrix, this.rotation[0], matrix);
            }

            state.parent = this.parent;
            state.parentVersion = parent?.version ?? 0;
            state.screenHeight = height;
            state.version++;
        }

        state.stamp = stamp;
        return state;
    }

    protected updateModelMatrix3d() {
        const state = this.inheritedTransform(false, this.sim?.getRenderStamp() ?? null);
        mat4.translate(state.matrix, this.centerOffset, this.modelMatrix);
    }

    protected updateModelMatrix2d() {
        if (!this.sim) throw logger.error(SIM_ELEMENT_3D_NOT_INIT_ERROR);

        mat4.identity(this.modelMatrix);

        const pos = posTo2dScreen(this.sim.getCamera(), this.pos, this.screenPosScratch);
        vec3.add(pos, this.centerOffset, pos);

        if (this.parent) {
            const state = this.parent.inheritedTransform(true, this.sim.getRenderStamp());
            mat4.translate(state.matrix, this.pos, this.modelMatrix);
        } else {
            mat4.translate(this.modelMatrix, pos, this.modelMatrix);
        }

        if (!this.negatedCenterOffsetValid) {
            vec3.negate(this.centerOffset, this.negatedCenterOffset);
            this.negatedCenterOffsetValid = true;
        }
        mat4.translate(this.modelMatrix, this.negatedCenterOffset, this.modelMatrix);
        mat4.rotateZ(this.modelMatrix, this.rotation[2], this.modelMatrix);
        mat4.translate(this.modelMatrix, this.centerOffset, this.modelMatrix);
    }

    getGeometryTopology() {
        return this.geometry.getTopology();
    }

    setWireframe(wireframe: boolean) {
        this.wireframe = wireframe;
    }

    isWireframe() {
        return this.wireframe;
    }

    getVertexCacheVersion() {
        return this.vertexCache.getVersion();
    }

    getMaterial() {
        return this.material;
    }

    getGeometry() {
        return this.geometry;
    }

    getVertices() {
        return this.geometry.getVertices();
    }

    getRelativePos() {
        return this.pos;
    }

    getPos() {
        const vec = vector3();
        this.updateModelMatrix3d();
        mat4.getTranslation(this.modelMatrix, vec);
        return vec;
    }

    getRotation() {
        return this.rotation;
    }

    getCenterOffset() {
        return this.centerOffset;
    }

    fill(newColor: Color, t = 0, f?: LerpFunc) {
        const materialColor = this.material.getColor();
        const diff = newColor.diff(materialColor);
        const finalColor = newColor.clone();

        return internalTransitionValues(
            (p) => {
                materialColor.r += diff.r * p;
                materialColor.g += diff.g * p;
                materialColor.b += diff.b * p;
                materialColor.a += diff.a * p;
                this.vertexCache.updated();
            },
            () => {
                this.material.setColor(finalColor);
                this.vertexCache.updated();
            },
            t,
            f
        );
    }

    fade(alpha: number, t = 0, f?: LerpFunc) {
        const diff = alpha - this.objectAlpha;

        return internalTransitionValues(
            (p) => {
                this.objectAlpha += diff * p;
            },
            () => {
                this.objectAlpha = alpha;
            },
            t,
            f
        );
    }

    getTransitionMaterial() {
        return this.nextMaterial;
    }

    getMaterialMix() {
        return Math.max(0, Math.min(1, this.materialMix));
    }

    setTexture(texture: Texture | null, options?: TextureAssignment) {
        this.nextMaterial = null;
        this.materialMix = 0;
        this.material.setTexture(texture, options);
        this.vertexCache.updated();
    }

    setMaterial(material: Material, t = 0, f?: LerpFunc) {
        const target = material.clone();
        const start = this.material.clone();
        this.nextMaterial = target;
        this.materialMix = 0;

        const startVertexColors = start.hasVertexColors() ? start.getVertexColors() : [];
        const targetVertexColors = target.hasVertexColors() ? target.getVertexColors() : [];
        const count = Math.max(startVertexColors.length, targetVertexColors.length);
        const from = (i: number) => startVertexColors[i] ?? start.getColor();
        const to = (i: number) => targetVertexColors[i] ?? target.getColor();
        let changesColor = !start.getColor().equals(target.getColor());
        for (let i = 0; !changesColor && i < count; i++) {
            changesColor = !from(i).equals(to(i));
        }

        const startRevision = this.material.getColorRevision();
        const targetRevision = target.getColorRevision();
        if (changesColor && t > 0) {
            this.material.setColor(start.getColor().clone());
            this.material.setHasVertexColors(count > 0);
            this.material.setVertexColors(Array.from({ length: count }, (_, i) => from(i).clone()));
        }

        return transitionValues(
            (p) => {
                if (this.nextMaterial !== target) return;

                this.materialMix += p;

                if (!changesColor) return;

                const mix = this.getMaterialMix();
                start.getColor().blend(target.getColor(), mix, this.material.getColor());
                const colors = this.material.getVertexColors();

                for (let i = 0; i < count; i++) {
                    from(i).blend(to(i), mix, colors[i]);
                }

                this.material.touchColors();
            },
            () => {
                if (this.nextMaterial !== target) return;

                if (
                    !changesColor &&
                    this.cachedColorRevision === startRevision &&
                    this.material.getColorRevision() === startRevision &&
                    target.getColorRevision() === targetRevision
                ) {
                    this.cachedColorRevision = targetRevision;
                } else {
                    this.vertexCache.updated();
                }

                this.material = target;
                this.nextMaterial = null;
                this.materialMix = 0;
            },
            t,
            f
        );
    }

    move(amount: Vector3, t = 0, f?: LerpFunc) {
        const tempAmount = cloneBuf(amount);
        const finalPos = cloneBuf(this.pos);
        vec3.add(finalPos, tempAmount, finalPos);

        return internalTransitionValues(
            (p) => {
                this.pos[0] += tempAmount[0] * p;
                this.pos[1] += tempAmount[1] * p;
                this.pos[2] += tempAmount[2] * p;
            },
            () => {
                this.pos = finalPos;
            },
            t,
            f
        );
    }

    moveTo(pos: Vector3, t = 0, f?: LerpFunc) {
        const tempPos = cloneBuf(pos);
        const diff = vector3();
        vec3.sub(tempPos, this.pos, diff);

        return internalTransitionValues(
            (p) => {
                this.pos[0] += diff[0] * p;
                this.pos[1] += diff[1] * p;
                this.pos[2] += diff[2] * p;
            },
            () => {
                this.pos = tempPos;
            },
            t,
            f
        );
    }

    rotateChildren(angle: Vector3) {
        for (let i = 0; i < this.children.length; i++) {
            this.children[i].rotate(angle);
        }
    }

    rotate(amount: Vector3, t = 0, f?: LerpFunc) {
        const finalRotation = cloneBuf(amount);
        vec3.add(finalRotation, this.rotation, finalRotation);
        const tempDiff = vector3();

        return internalTransitionValues(
            (p) => {
                vec3.scale(amount, p, tempDiff);

                this.rotation[0] += tempDiff[0];
                this.rotation[1] += tempDiff[1];
                this.rotation[2] += tempDiff[2];
            },
            () => {
                this.rotation = finalRotation;
            },
            t,
            f
        );
    }

    rotateTo(rot: Vector3, t = 0, f?: LerpFunc) {
        const diff = vec3.sub(rot, this.rotation);
        const tempDiff = vector3();

        return internalTransitionValues(
            (p) => {
                vec3.scale(diff, p, tempDiff);

                this.rotation[0] += tempDiff[0];
                this.rotation[1] += tempDiff[1];
                this.rotation[2] += tempDiff[2];
            },
            () => {
                this.rotation = cloneBuf(rot);
            },
            t,
            f
        );
    }

    animateVerticesFrom(vertices: Vector3[], t: number, f?: LerpFunc) {
        if (this.getVertexCount() !== vertices.length) {
            throw logger.error(
                `Expected vertex array of same length, found ${this.getVertexCount()}::${vertices.length}`
            );
        }

        return this.geometry.animateFrom(vertices, t, f);
    }

    getVertexCount() {
        return this.getVertices().length;
    }

    isDrawable() {
        return (
            !this.isEmpty &&
            !this.getMaterial().hidesWhileLoading() &&
            !this.getTransitionMaterial()?.hidesWhileLoading()
        );
    }

    getPackedVertexCount(): number {
        this.refreshGeometry();
        return (
            this.getTextureLayout()?.vertexIndices.length ?? this.getGeometry().getVertices().length
        );
    }

    getTreeVertexCount() {
        let vertexCount = this.getPackedVertexCount();
        for (let i = 0; i < this.children.length; i++) {
            vertexCount += this.children[i].getTreeVertexCount();
        }

        return vertexCount;
    }

    getIndexCount() {
        let indexCount = this.getIndexBuffer().length;
        for (let i = 0; i < this.children.length; i++) {
            indexCount += this.children[i].getIndexCount();
        }

        return indexCount;
    }

    protected refreshGeometry() {
        if (this.geometry.hasUpdated()) {
            this.geometry.compute();
            this.vertexCache.updated();
        }
    }

    private getTextureLayout() {
        if (!this.shader || this.isWireframe()) return null;
        if (!this.material.getTexture() && !this.nextMaterial?.getTexture()) return null;
        const backend = this.shader.getCompatibleBackend();
        if (
            this.shader !== getDefaultShaderForBackend(backend) &&
            this.shader !== getDefaultVertexColorShaderForBackend(backend)
        )
            return null;
        return this.getGeometry().getTextureLayout();
    }

    getVertexCallBuffer() {
        if (!this.shader) throw logger.error(SIM_ELEMENT_3D_NOT_INIT_ERROR);

        this.refreshGeometry();
        const layout = this.getTextureLayout();
        if (
            this.vertexCache.shouldUpdate() ||
            layout !== this.cachedTextureLayout ||
            this.cachedColorRevision !== this.material.getColorRevision()
        ) {
            this.cachedColorRevision = this.material.getColorRevision();
            this.cachedTextureLayout = layout;

            const geometry = this.getGeometry();
            const vertices = geometry.getVertices();
            const count = layout?.vertexIndices.length ?? vertices.length;

            if (!layout) geometry.prepareUVs();

            const stride = this.shader.getBufferLength();
            let vertexBuffer = this.vertexCache.getCache();
            if (vertexBuffer.length !== count * stride) {
                vertexBuffer = new Float32Array(count * stride);
            }

            for (let i = 0; i < count; i++) {
                const index = layout?.vertexIndices[i] ?? i;
                this.shader.setVertexInfo(
                    this,
                    vertexBuffer,
                    vertices[index],
                    index,
                    i * stride,
                    layout?.uvs[i]
                );
            }

            this.vertexCache.setCache(vertexBuffer);

            return vertexBuffer;
        }

        return this.vertexCache.getCache();
    }

    getIndexBuffer() {
        const order =
            this.getTextureLayout()?.triangleIndices ??
            this.getGeometry().getIndexes(this.isWireframe());
        if (!this.indexBufferCache || this.indexBufferCache.source !== order) {
            this.indexBufferCache = { cache: new Uint32Array(order), source: order };
        }
        return this.indexBufferCache.cache;
    }
}

export class EmptyElement extends SimulationElement3d {
    protected geometry = new BlankGeometry();
    private label: string | null;
    isEmpty = true;

    constructor(label?: string) {
        super(vector3(), vector3());
        this.label = label ?? null;
    }

    getLabel() {
        return this.label;
    }
}

export abstract class SimulationElement2d extends SimulationElement3d {
    is3d = false;

    constructor(pos: Vector2, rotation = vector3(), color?: Color) {
        super(vector3FromVector2(pos), rotation, color);
    }

    rotate2d(amount: number, t = 0, f?: LerpFunc) {
        return super.rotate(vector3(0, 0, amount), t, f);
    }

    rotateTo2d(rot: number, t = 0, f?: LerpFunc) {
        return super.rotateTo(vector3(0, 0, rot), t, f);
    }

    getModelMatrix() {
        super.updateModelMatrix2d();
        return this.modelMatrix;
    }
}

export class Plane extends SimulationElement3d {
    protected geometry: PlaneGeometry;
    points: Vertex[];

    constructor(pos: Vector3, points: Vertex[], color?: Color, rotation = vector3()) {
        super(pos, rotation, color);
        this.rotation = rotation;
        this.points = points;
        this.geometry = new PlaneGeometry(points.map((vert) => vert.getPos()));
        this.geometry.setUVSources(points);
    }

    setPoints(newPoints: Vertex[]) {
        this.points = newPoints;
        this.geometry.setUVSources(newPoints);
        this.geometry.updateVertices(newPoints.map((point) => point.getPos()));
        this.vertexCache.updated();
    }
}

export class Square extends SimulationElement2d {
    protected geometry: SquareGeometry;
    private width: number;
    private height: number;
    /**
     * @param centerOffset{Vector2} - A vector2 of values from 0 to 1
     * @param vertexColors{Record<number, Color>} - 0 is top left vertex, numbers increase clockwise
     */
    constructor(pos: Vector2, width: number, height: number, color?: Color, rotation?: number) {
        super(pos, vector3(0, 0, rotation), color);

        this.width = width;
        this.height = height;
        this.geometry = new SquareGeometry(this.width, this.height);
    }

    getWidth() {
        return this.width;
    }

    getHeight() {
        return this.height;
    }

    scaleWidth(amount: number, t = 0, f?: LerpFunc) {
        const finalWidth = this.width * amount;
        const diffWidth = finalWidth - this.width;

        return internalTransitionValues(
            (p) => {
                this.width += diffWidth * p;
                this.geometry.setWidth(this.width);
                this.vertexCache.updated();
            },
            () => {
                this.width = finalWidth;
                this.geometry.setWidth(this.width);
                this.vertexCache.updated();
            },
            t,
            f
        );
    }

    scaleHeight(amount: number, t = 0, f?: LerpFunc) {
        const finalHeight = this.height * amount;
        const diffHeight = finalHeight - this.height;

        return internalTransitionValues(
            (p) => {
                this.height += diffHeight * p;
                this.geometry.setHeight(this.height);
                this.vertexCache.updated();
            },
            () => {
                this.height = finalHeight;
                this.geometry.setHeight(this.height);
                this.vertexCache.updated();
            },
            t,
            f
        );
    }

    scale(amount: number, t = 0, f?: LerpFunc) {
        const finalWidth = this.width * amount;
        const finalHeight = this.height * amount;
        const diffWidth = finalWidth - this.width;
        const diffHeight = finalHeight - this.height;

        return internalTransitionValues(
            (p) => {
                this.width += diffWidth * p;
                this.height += diffHeight * p;
                this.geometry.setWidth(this.width);
                this.geometry.setHeight(this.height);
                this.vertexCache.updated();
            },
            () => {
                this.width = finalWidth;
                this.height = finalHeight;
                this.geometry.setWidth(this.width);
                this.geometry.setHeight(this.height);
                this.vertexCache.updated();
            },
            t,
            f
        );
    }

    setWidth(num: number, t = 0, f?: LerpFunc) {
        const diffWidth = num - this.width;

        return internalTransitionValues(
            (p) => {
                this.width += diffWidth * p;
                this.geometry.setWidth(this.width);
                this.vertexCache.updated();
            },
            () => {
                this.width = num;
                this.geometry.setWidth(this.width);
                this.vertexCache.updated();
            },
            t,
            f
        );
    }

    setHeight(num: number, t = 0, f?: LerpFunc) {
        const diffHeight = num - this.height;

        return internalTransitionValues(
            (p) => {
                this.height += diffHeight * p;
                this.geometry.setHeight(this.height);
                this.vertexCache.updated();
            },
            () => {
                this.height = num;
                this.geometry.setHeight(this.height);
                this.vertexCache.updated();
            },
            t,
            f
        );
    }
}

export class Circle extends SimulationElement2d {
    protected geometry: CircleGeometry;

    constructor(pos: Vector2, radius: number, color?: Color, detail = 50) {
        super(pos, vector3(), color);

        this.geometry = new CircleGeometry(radius, detail);
    }

    setDetail(detail: number) {
        this.geometry.setDetail(detail);
    }

    setRadius(num: number, t = 0, f?: LerpFunc) {
        let radius = this.geometry.getRadius();
        const diff = num - radius;

        return internalTransitionValues(
            (p) => {
                radius += diff * p;
                this.geometry.setRadius(radius);
                this.vertexCache.updated();
            },
            () => {
                radius = num;
                this.geometry.setRadius(radius);
                this.vertexCache.updated();
            },
            t,
            f
        );
    }

    scale(amount: number, t = 0, f?: LerpFunc) {
        let radius = this.geometry.getRadius();
        const finalRadius = radius * amount;
        const diff = finalRadius - radius;

        return internalTransitionValues(
            (p) => {
                radius += diff * p;
                this.geometry.setRadius(radius);
                this.vertexCache.updated();
            },
            () => {
                radius = finalRadius;
                this.geometry.setRadius(radius);
                this.vertexCache.updated();
            },
            t,
            f
        );
    }
}

export class OutlineCircle extends Circle {
    constructor(pos: Vector2, radius: number, color?: Color, detail?: number) {
        super(pos, radius, color, detail);

        this.geometry = new OutlineCircleGeometry(radius, this.geometry.getDetail());
        this.setWireframe(true);
    }
}

export class Polygon extends SimulationElement2d {
    protected geometry: PolygonGeometry;

    constructor(pos: Vector2, vertices: Vertex[], color?: Color, rotation?: number) {
        super(pos, vector3(0, 0, rotation), color);

        const vectors = vertices.map((vert) => vert.getPos());
        const prevColor = this.getColor();

        this.geometry = new PolygonGeometry(vectors);
        this.geometry.setUVSources(vertices);
        this.material = new VertexColorMaterial([]);
        this.material.setColor(prevColor);
        const colors = vertices.map((vert) => vert.getColor() ?? this.material.getColor());
        this.material.setVertexColors(colors);
    }

    onAddToScene(sim: Simulation) {
        super.onAddToScene(sim, getDefaultVertexColorShaderForBackend);
    }

    getVertices() {
        return this.geometry.getVertices();
    }

    setVertices(vertices: Vertex[], t = 0, f?: LerpFunc) {
        this.geometry.setUVSources(vertices);
        const newVertices = vertices.map((vert) => vert.getPos());
        const newColors = vertices.map((vert) => vert.getColor() ?? this.material.getColor());
        const oldColors = this.material.getVertexColors();
        const oldVertices = this.geometry.getControlPoints();
        while (oldColors.length < oldVertices.length) oldColors.push(this.getColor().clone());
        this.material.setHasVertexColors(true);

        const lastVert = oldVertices.length > 0 ? oldVertices[oldVertices.length - 1] : vector3();
        const lastColor =
            oldColors.length > 0 ? oldColors[oldColors.length - 1] : this.material.getColor();

        while (newVertices.length > oldVertices.length) {
            oldVertices.push(cloneBuf(lastVert));
            oldColors.push(lastColor.clone());
        }

        // at this point oldVertices length is assumed to be greater than or equal to newVertices length

        const initialPositions = oldVertices.map((vert) => cloneBuf(vert));
        const posChanges = newVertices.map((vert, i) => {
            const vec = vector3();
            vec3.sub(vert, oldVertices[i], vec);
            return vec;
        });

        for (let i = newVertices.length; i < oldVertices.length; i++) {
            const vec = cloneBuf(newVertices[newVertices.length - 1]);
            vec3.sub(vec, oldVertices[i], vec);
            posChanges.push(vec);
        }

        const initialColors = oldColors.map((oldColor) => oldColor.clone());
        const colorChanges = newColors.map((currentColor, index) =>
            currentColor.diff(oldColors[index])
        );

        for (let i = newVertices.length; i < oldVertices.length; i++) {
            colorChanges.push(newColors[newColors.length - 1].diff(oldColors[i]));
        }

        return internalTransitionValues(
            (p) => {
                for (let i = 0; i < oldVertices.length; i++) {
                    const vert = oldVertices[i];
                    const currentColor = oldColors[i];
                    const posChange = cloneBuf(posChanges[i]);
                    const colorChange = colorChanges[i].clone();

                    vec3.scale(posChange, p, posChange);
                    vec3.add(vert, posChange, vert);

                    currentColor.r += colorChange.r * p;
                    currentColor.g += colorChange.g * p;
                    currentColor.b += colorChange.b * p;
                    currentColor.a += colorChange.a * p;
                }
                this.geometry.invalidate();
                this.vertexCache.updated();
            },
            () => {
                for (let i = 0; i < oldVertices.length; i++) {
                    const vert = oldVertices[i];
                    const currentColor = oldColors[i];
                    const initPos = initialPositions[i];
                    const initColor = initialColors[i];

                    vec3.add(initPos, posChanges[i], initPos);

                    initColor.r += colorChanges[i].r;
                    initColor.g += colorChanges[i].g;
                    initColor.b += colorChanges[i].b;
                    initColor.a += colorChanges[i].a;

                    vert.set(initPos);
                    currentColor.setValues(initColor);
                }
                oldVertices.splice(newVertices.length, oldVertices.length);
                oldColors.splice(newColors.length, oldColors.length);
                this.geometry.invalidate();
                this.vertexCache.updated();
            },
            t,
            f
        );
    }
}

export class Line3d extends SimulationElement3d {
    protected geometry: Line3dGeometry;
    private to: Vector3;
    private thickness: number;

    constructor(pos: Vertex, to: Vertex, thickness: number) {
        super(pos.getPos(), vector3(), to.getColor() ?? undefined);

        this.thickness = thickness;

        this.to = to.getPos();
        vec3.sub(this.to, this.pos, this.to);

        this.geometry = new Line3dGeometry(this.pos, this.to, this.thickness);
    }

    setStart(pos: Vector3, t = 0, f?: LerpFunc) {
        return this.moveTo(pos, t, f);
    }

    setEnd(pos: Vector3, t = 0, f?: LerpFunc) {
        const diff = vector3();
        vec3.sub(pos, this.to, diff);

        return internalTransitionValues(
            (p) => {
                this.to[0] += diff[0] * p;
                this.to[1] += diff[1] * p;
                this.to[2] += diff[2] * p;
                this.geometry.invalidate();
                this.vertexCache.updated();
            },
            () => {
                this.to[0] = pos[0];
                this.to[1] = pos[1];
                this.to[2] = pos[2];
                this.geometry.invalidate();
                this.vertexCache.updated();
            },
            t,
            f
        );
    }
}

export class Line2d extends SimulationElement2d {
    protected geometry: Line2dGeometry;
    private to: Vector3;
    private thickness: number;

    constructor(from: Vertex, to: Vertex, thickness = 1) {
        super(vector2FromVector3(from.getPos()), vector3(), from.getColor() ?? undefined);

        this.thickness = thickness;

        this.to = to.getPos();
        vec2.sub(this.to, this.pos, this.to);

        this.geometry = new Line2dGeometry(this.pos, this.to, this.thickness);
    }

    setStart(pos: Vector3, t = 0, f?: LerpFunc) {
        return this.moveTo(pos, t, f);
    }

    setEnd(pos: Vector3, t = 0, f?: LerpFunc) {
        const tempPos = cloneBuf(pos);
        const diff = vector3();
        vec2.sub(tempPos, this.to, diff);

        return internalTransitionValues(
            (p) => {
                this.to[0] += diff[0] * p;
                this.to[1] += diff[1] * p;
                this.geometry.invalidate();
                this.vertexCache.updated();
            },
            () => {
                this.to[0] = tempPos[0];
                this.to[1] = tempPos[1];
                this.geometry.invalidate();
                this.vertexCache.updated();
            },
            t,
            f
        );
    }
}

export class Cube extends SimulationElement3d {
    protected geometry: CubeGeometry;
    private width: number;
    private height: number;
    private depth: number;

    constructor(
        pos: Vector3,
        width: number,
        height: number,
        depth: number,
        color?: Color,
        rotation = vector3()
    ) {
        super(pos, rotation, color);

        this.width = width;
        this.height = height;
        this.depth = depth;
        this.rotation = rotation || vector3();

        this.geometry = new CubeGeometry(this.width, this.height, this.depth);
    }

    setWidth(width: number, t = 0, f?: LerpFunc) {
        const diff = width - this.width;

        return internalTransitionValues(
            (p) => {
                this.width += diff * p;
                this.geometry.setWidth(this.width);
                this.vertexCache.updated();
            },
            () => {
                this.width = width;
                this.geometry.setWidth(this.width);
                this.vertexCache.updated();
            },
            t,
            f
        );
    }

    setHeight(height: number, t = 0, f?: LerpFunc) {
        const diff = height - this.width;

        return internalTransitionValues(
            (p) => {
                this.height += diff * p;
                this.geometry.setHeight(this.height);
                this.vertexCache.updated();
            },
            () => {
                this.height = height;
                this.geometry.setHeight(this.height);
                this.vertexCache.updated();
            },
            t,
            f
        );
    }

    setDepth(depth: number, t = 0, f?: LerpFunc) {
        const diff = depth - this.width;

        return internalTransitionValues(
            (p) => {
                this.depth += diff * p;
                this.geometry.setDepth(this.depth);
                this.vertexCache.updated();
            },
            () => {
                this.depth = depth;
                this.geometry.setDepth(this.depth);
                this.vertexCache.updated();
            },
            t,
            f
        );
    }

    scale(amount: number, t = 0, f?: LerpFunc) {
        const finalWidth = this.width * amount;
        const finalHeight = this.height * amount;
        const finalDepth = this.depth * amount;

        const widthDiff = finalWidth - this.width;
        const heightDiff = finalHeight - this.height;
        const depthDiff = finalDepth - this.depth;

        return internalTransitionValues(
            (p) => {
                this.width += widthDiff * p;
                this.height += heightDiff * p;
                this.depth += depthDiff * p;

                this.geometry.setWidth(this.width);
                this.geometry.setHeight(this.height);
                this.geometry.setDepth(this.depth);

                this.vertexCache.updated();
            },
            () => {
                this.width = finalWidth;
                this.height = finalHeight;
                this.depth = finalDepth;

                this.geometry.setWidth(this.width);
                this.geometry.setHeight(this.height);
                this.geometry.setDepth(this.depth);

                this.vertexCache.updated();
            },
            t,
            f
        );
    }
}

export class BezierCurve2d {
    private points: Vector2[];
    private length: number;

    constructor(points: Vector2[]) {
        if (points.length === 0) throw logger.error('Expected 1 or more points for BezierCurve2d');

        this.points = points;

        const dist = distance2d(points[0], points[points.length - 1]);

        this.length = this.estimateLength(dist);
    }

    interpolateSlope(t: number) {
        t = Math.max(0, Math.min(1, t));

        let vectors = this.points;
        const slopeVector = vector2(1);

        while (vectors.length > 2) {
            const newVectors: Vector2[] = [];

            for (let i = 1; i < vectors.length - 1; i++) {
                const from = vector2();
                const to = vector2();

                vec2.sub(vectors[i], vectors[i - 1], from);
                vec2.scale(from, t, from);
                vec2.add(from, vectors[i - 1], from);

                vec2.sub(vectors[i + 1], vectors[i], to);
                vec2.scale(to, t, to);
                vec2.add(to, vectors[i], to);

                if (i === 1) {
                    newVectors.push(from);
                }

                newVectors.push(to);
            }

            vectors = newVectors;
        }

        vec2.sub(vectors[1], vectors[0], slopeVector);

        const resVector = vector2();
        vec2.scale(slopeVector, t, resVector);
        vec2.add(resVector, vectors[0], resVector);

        return [resVector, slopeVector] as const;
    }

    interpolate(t: number) {
        const [vec] = this.interpolateSlope(t);
        return vec;
    }

    getPoints() {
        return this.points;
    }

    estimateLength(detail: number) {
        let totalDist = 0;

        for (let i = 0; i < detail - 1; i++) {
            const t1 = i / detail;
            const t2 = (i + 1) / detail;

            const p1 = this.interpolate(t1);
            const p2 = this.interpolate(t2);

            const dist = distance2d(p1, p2);

            totalDist += dist;
        }

        return totalDist;
    }

    getLength() {
        return this.length;
    }
}

export class CubicBezierCurve2d extends BezierCurve2d {
    private detail: number | undefined;
    private colors: (Color | null)[];

    constructor(
        points: [Vector2, Vector2, Vector2, Vector2],
        detail?: number,
        colors?: (Color | null)[]
    ) {
        super(points);

        this.detail = detail;
        this.colors = colors ?? [];
    }

    getDetail() {
        return this.detail;
    }

    getColors() {
        return this.colors;
    }
}

export class SplinePoint2d {
    private start: Vertex | null;
    private end: Vertex;
    private control1: Vector2 | null;
    private control2: Vector2;
    private rawControls: [Vector2, Vector2];
    private detail: number | undefined;

    constructor(
        start: Vertex | null,
        end: Vertex,
        control1: Vector2 | null,
        control2: Vector2,
        rawControls: [Vector2, Vector2],
        detail?: number
    ) {
        this.start = start;
        this.end = end;
        this.control1 = control1;
        this.control2 = control2;
        this.rawControls = rawControls;

        this.detail = detail;
    }

    getStart() {
        return this.start;
    }

    getEnd() {
        return this.end;
    }

    getControls() {
        return [this.control1, this.control2] as const;
    }

    getRawControls() {
        return this.rawControls;
    }

    getDetail() {
        return this.detail;
    }

    getColors(prevColor?: Color | null): [Color | null, Color | null] {
        const startColor = this.start ? this.start.getColor() : (prevColor ?? null);
        return [startColor, this.end.getColor()];
    }

    getVectorArray(prevEnd: Vector2 | null, prevControl: Vector2 | null) {
        const start = this.start ? vector2FromVector3(this.start.getPos()) : (prevEnd ?? vector2());
        const firstControl = this.start
            ? cloneBuf(this.control1 ?? start)
            : vec2.add(start, this.control1 ?? prevControl ?? vector2());

        return [start, firstControl, this.control2, vector2FromVector3(this.end.getPos())] as const;
    }

    clone() {
        return new SplinePoint2d(
            this.start,
            this.end,
            this.control1,
            this.control2,
            this.rawControls,
            this.detail
        );
    }
}

export class Spline2d extends SimulationElement2d {
    protected geometry: Spline2dGeometry;
    private thickness: number;
    private detail: number;
    private interpolateStart: number;
    private interpolateLimit: number;
    private length: number;

    constructor(pos: Vertex, points: SplinePoint2d[], thickness = 1, detail = 40) {
        const tempPos = vector2FromVector3(pos.getPos());
        super(tempPos, vector3(), pos.getColor() ?? undefined);

        this.thickness = thickness;
        this.detail = detail;
        this.interpolateStart = 0;
        this.interpolateLimit = 1;
        this.length = 0;

        this.geometry = new Spline2dGeometry(points, this.thickness, this.detail);
        this.material = new VertexColorMaterial([]);
        this.material.setColor(pos.getColor() ?? globalInfo.getDefaultColor());

        this.setVertexColors();
        this.estimateLength();
    }

    onAddToScene(sim: Simulation) {
        super.onAddToScene(sim, getDefaultVertexColorShaderForBackend);
    }

    protected setVertexColors() {
        const numVertices = this.geometry.getVertices().length;
        const curves = this.geometry.getCurves();
        const curveVertexIndices = this.geometry.getCurveVertexIndices();
        const vertexInterpolations = this.geometry.getVertexInterpolations();
        const colorArray: Color[] = Array(numVertices);
        let currentCurveIndex = 0;

        for (let i = 0; i < numVertices / 2; i++) {
            if (i >= curveVertexIndices[currentCurveIndex]) currentCurveIndex++;

            const curveColors = curves[currentCurveIndex]
                .getColors()
                .map((item) => item ?? this.material.getColor());
            const vertexColor = interpolateColors(curveColors, vertexInterpolations[i]);
            colorArray[i] = vertexColor;
            colorArray[numVertices - i - 1] = vertexColor;
        }
        this.material.setVertexColors(colorArray);
    }

    getVertexCallBuffer() {
        this.refreshGeometry();
        if (this.vertexCache.shouldUpdate()) {
            this.setVertexColors();
        }

        return super.getVertexCallBuffer();
    }

    isTransparent() {
        const curves = this.geometry.getCurves();
        for (let i = 0; i < curves.length; i++) {
            const colors = curves[i].getColors();
            for (let j = 0; j < colors.length; j++) {
                if (colors[j]?.isTransparent()) return true;
            }
        }

        return false;
    }

    private estimateLength() {
        this.length = 0;
        const curves = this.geometry.getCurves();

        for (let i = 0; i < curves.length; i++) {
            this.length += curves[i].getLength();
        }
    }

    getLength() {
        return this.length;
    }

    setInterpolateStart(start: number, t = 0, f?: LerpFunc) {
        const diff = start - this.interpolateStart;

        return internalTransitionValues(
            (p) => {
                this.interpolateStart += diff * p;
                this.geometry.updateInterpolationStart(this.interpolateStart);
                this.vertexCache.updated();
            },
            () => {
                this.interpolateStart = start;
                this.geometry.updateInterpolationStart(this.interpolateStart);
                this.vertexCache.updated();
            },
            t,
            f
        );
    }

    setInterpolateLimit(limit: number, t = 0, f?: LerpFunc) {
        const diff = limit - this.interpolateLimit;

        return internalTransitionValues(
            (p) => {
                this.interpolateLimit += diff * p;
                this.geometry.updateInterpolationLimit(this.interpolateLimit);
                this.vertexCache.updated();
            },
            () => {
                this.interpolateLimit = limit;
                this.geometry.updateInterpolationLimit(this.interpolateLimit);
                this.vertexCache.updated();
            },
            t,
            f
        );
    }

    updatePoint(pointIndex: number, newPoint: SplinePoint2d) {
        this.geometry.updatePoint(pointIndex, newPoint);
        this.estimateLength();
        this.vertexCache.updated();
    }

    updatePointAbsolute(pointIndex: number, newPoint: SplinePoint2d) {
        const clonePoint = newPoint.clone();

        const start = clonePoint.getStart()?.getPos() ?? vector3();
        const end = clonePoint.getEnd().getPos();
        const pos = this.getRelativePos();

        vec3.sub(start, pos, start);
        vec3.sub(end, pos, end);

        this.geometry.updatePoint(pointIndex, clonePoint);
        this.estimateLength();
        this.vertexCache.updated();
    }

    setThickness(thickness: number, t = 0, f?: LerpFunc) {
        const diff = thickness - this.thickness;

        return internalTransitionValues(
            (p) => {
                this.thickness += diff * p;
                this.geometry.updateThickness(this.thickness);
                this.vertexCache.updated();
            },
            () => {
                this.thickness = thickness;
                this.geometry.updateThickness(this.thickness);
                this.vertexCache.updated();
            },
            t,
            f
        );
    }

    interpolateSlope(t: number) {
        const curves = this.geometry.getCurves();
        const totalLength = this.length;
        let currentLength = 0;

        let index = 0;
        let diff = 0;

        for (let i = 0; i < curves.length; i++) {
            if ((currentLength + curves[i].getLength()) / totalLength >= t) {
                let dist = totalLength * t;
                dist -= currentLength;

                diff = dist / curves[i].getLength();

                index = i;
                break;
            }

            currentLength += curves[i].getLength();
        }

        if (curves.length === 0) return [vector2(), vector2()];
        return curves[index].interpolateSlope(diff);
    }

    interpolate(t: number) {
        const [vec] = this.interpolateSlope(t);
        return vec;
    }

    fillAll(color: Color, t = 0, f?: LerpFunc) {
        const points = this.geometry.getPoints();
        const pointColors = points.map((point) => point.getColors());
        const colorDiffs = pointColors.map(
            (colors) =>
                [colors[0]?.toVec4(), colors[1]?.toVec4()].map((colorVec) => {
                    if (colorVec === undefined) return undefined;

                    colorVec[0] = color.r - colorVec[0];
                    colorVec[1] = color.g - colorVec[1];
                    colorVec[2] = color.b - colorVec[2];
                    colorVec[3] = color.a - colorVec[3];
                    return colorVec;
                }) as [Vector4 | undefined, Vector4 | undefined]
        );

        return Promise.all([
            this.fill(color, t, f),
            internalTransitionValues(
                (p) => {
                    for (let i = 0; i < pointColors.length; i++) {
                        const colors = pointColors[i];
                        const diffs = colorDiffs[i];

                        if (colors[0]) {
                            colors[0].r += diffs[0]![0] * p;
                            colors[0].g += diffs[0]![1] * p;
                            colors[0].b += diffs[0]![2] * p;
                            colors[0].a += diffs[0]![3] * p;
                        }

                        if (colors[1]) {
                            colors[1].r += diffs[1]![0] * p;
                            colors[1].g += diffs[1]![1] * p;
                            colors[1].b += diffs[1]![2] * p;
                            colors[1].a += diffs[1]![3] * p;
                        }
                    }

                    this.vertexCache.updated();
                },
                () => {
                    for (let i = 0; i < pointColors.length; i++) {
                        const colors = pointColors[0];

                        colors[0]?.setValues(color);
                        colors[1]?.setValues(color);
                    }
                    this.vertexCache.updated();
                },
                t,
                f
            )
        ]);
    }
}

export class Instance<T extends SimulationElement3d> extends SimulationElement3d {
    protected geometry: BlankGeometry;
    private obj: T;
    private instanceMatrix: Mat4[];
    private matrixBuffer: Float32Array;
    private instanceGpuBuffer: MemoBuffer | null = null;
    private baseMat: Mat4;
    private dirtyMatrixStart = Infinity;
    private dirtyMatrixEnd = 0;
    private uploadedGeneration = -1;
    private matrixSnapshot: Float32Array | null = null;
    private maxInstances: number;
    isInstance = true;
    private ownAppearance = false;
    private templateVersion = -1;

    constructor(obj: T, numInstances: number) {
        super(vector3(), vector3());

        this.maxInstances = 32;
        this.baseMat = matrix4();
        this.matrixBuffer = new Float32Array(this.maxInstances * this.baseMat.length);
        obj.isInstanced = true;
        this.obj = obj;
        this.instanceMatrix = [];
        this.is3d = obj.is3d;
        this.geometry = new BlankGeometry();

        this.setInstanceCount(numInstances);
    }

    setInstanceCount(numInstances: number, forceResizeBuffer = false) {
        if (!Number.isInteger(numInstances) || numInstances < 0) {
            throw logger.error(
                numInstances < 0
                    ? 'Num instances is less than 0'
                    : 'Num instances must be an integer'
            );
        }

        const matrixLength = this.baseMat.length;
        const retained = Math.min(numInstances, this.instanceMatrix.length);
        if (numInstances > this.maxInstances || forceResizeBuffer) {
            const capacity = Math.max(1, numInstances);
            const replacement = new Float32Array(capacity * matrixLength);
            replacement.set(this.matrixBuffer.subarray(0, retained * matrixLength));
            this.trackMatrixEdits(retained);
            this.matrixSnapshot = null;
            this.matrixBuffer = replacement;
            this.maxInstances = capacity;
        }

        if (retained < numInstances) {
            this.dirtyMatrixStart = Math.min(this.dirtyMatrixStart, retained);
            this.dirtyMatrixEnd = Math.max(this.dirtyMatrixEnd, numInstances);
        }

        this.instanceMatrix.length = retained;
        for (let i = retained; i < numInstances; i++) {
            this.instanceMatrix.push(cloneBuf(this.baseMat));
            this.matrixBuffer.set(this.baseMat, i * matrixLength);
        }
    }

    setInstance(instance: number, transformation: Mat4) {
        if (!Number.isInteger(instance) || instance >= this.instanceMatrix.length || instance < 0) {
            return;
        }

        this.instanceMatrix[instance] = transformation;
        const offset = instance * this.baseMat.length;
        if (transformation.every((value, i) => value === this.matrixBuffer[offset + i])) return;
        this.dirtyMatrixStart = Math.min(this.dirtyMatrixStart, instance);
        this.dirtyMatrixEnd = Math.max(this.dirtyMatrixEnd, instance + 1);
        this.matrixBuffer.set(transformation, offset);
    }

    getInstanceGpuBuffer() {
        return this.instanceGpuBuffer;
    }

    setInstanceGpuBuffer(buffer: MemoBuffer) {
        this.instanceGpuBuffer = buffer;
        this.uploadedGeneration = -1;
    }

    delete() {
        this.instanceGpuBuffer?.destroy();
        this.instanceGpuBuffer = null;
        super.delete();
    }

    private trackMatrixEdits(count: number) {
        if (!this.matrixSnapshot) return;
        const size = this.baseMat.length;
        for (let i = 0; i < count * size; i++) {
            if (this.matrixBuffer[i] === this.matrixSnapshot[i]) continue;
            const matrix = Math.floor(i / size);
            this.dirtyMatrixStart = Math.min(this.dirtyMatrixStart, matrix);
            this.dirtyMatrixEnd = Math.max(this.dirtyMatrixEnd, matrix + 1);
        }
    }

    uploadInstanceMatrices(buffer: MemoBuffer) {
        const count = this.getInstanceCount();
        buffer.ensureCapacity(count * mat4ByteLength);
        if (buffer.getGeneration() !== this.uploadedGeneration) {
            this.dirtyMatrixStart = 0;
            this.dirtyMatrixEnd = count;
        } else {
            this.trackMatrixEdits(count);
        }

        const first = this.dirtyMatrixStart;
        const end = Math.min(count, this.dirtyMatrixEnd);
        if (first < end) {
            const offset = first * this.baseMat.length;
            const changed = this.matrixBuffer.subarray(offset, end * this.baseMat.length);
            buffer.write(changed, first * mat4ByteLength);
            this.matrixSnapshot?.set(changed, offset);
        }

        this.uploadedGeneration = buffer.getGeneration();
        this.dirtyMatrixStart = Infinity;
        this.dirtyMatrixEnd = 0;
    }

    getInstanceMatrices() {
        return this.instanceMatrix;
    }

    getInstanceCount() {
        return this.instanceMatrix.length;
    }

    getInstanceBuffer() {
        this.matrixSnapshot ??= this.matrixBuffer.slice();
        return this.matrixBuffer;
    }

    getPackedVertexCount(): number {
        const templateCount = this.obj.getPackedVertexCount();
        return this.ownAppearance ? super.getPackedVertexCount() : templateCount;
    }

    getGeometryTopology() {
        return this.obj.getGeometryTopology();
    }

    getGeometry(): Geometry<object> {
        return this.obj.getGeometry();
    }

    getMaterial(): Material {
        return this.ownAppearance ? this.material : this.obj.getMaterial();
    }

    getTransitionMaterial(): Material | null {
        return this.ownAppearance
            ? super.getTransitionMaterial()
            : this.obj.getTransitionMaterial();
    }

    getMaterialMix(): number {
        return this.ownAppearance ? super.getMaterialMix() : this.obj.getMaterialMix();
    }

    isTransparent(): boolean {
        return this.ownAppearance
            ? super.isTransparent()
            : this.getObjectAlpha() < 1 || this.obj.isTransparent();
    }

    private ownMaterial() {
        if (this.ownAppearance) return;
        this.material = this.obj.getMaterial().clone();
        this.ownAppearance = true;
    }

    setTexture(texture: Texture | null, options?: TextureAssignment) {
        this.ownMaterial();
        super.setTexture(texture, options);
    }

    setMaterial(material: Material, seconds = 0, easing?: LerpFunc) {
        this.ownMaterial();
        return super.setMaterial(material, seconds, easing);
    }

    getVertexCallBuffer(): Float32Array {
        const template = this.obj.getVertexCallBuffer();
        if (!this.ownAppearance) return template;
        const version = this.obj.getVertexCacheVersion();
        if (this.templateVersion !== version) {
            this.templateVersion = version;
            this.vertexCache.updated();
        }
        return super.getVertexCallBuffer();
    }

    getVertexCacheVersion(): number {
        return this.ownAppearance
            ? -1 - super.getVertexCacheVersion()
            : this.obj.getVertexCacheVersion();
    }

    getIndexBuffer(): Uint32Array {
        return this.ownAppearance ? super.getIndexBuffer() : this.obj.getIndexBuffer();
    }

    getWorldCenter(out: Vector3) {
        return this.obj.getWorldCenter(out);
    }

    getModelMatrix() {
        return this.obj.getModelMatrix();
    }

    onAddToScene(
        sim: Simulation,
        backendSpecificShaderFetchFn: (
            type: BackendType
        ) => SimJSShader = getDefaultShaderForBackend
    ) {
        super.onAddToScene(sim, backendSpecificShaderFetchFn);
        this.obj.onAddToScene(sim, backendSpecificShaderFetchFn);
    }
}

export class TraceLines2d extends SimulationElement2d {
    protected geometry: TraceLinesGeometry;

    constructor(color?: Color, maxLen?: number) {
        super(vector2(), vector3(), color);
        this.geometry = new TraceLinesGeometry(maxLen);
        this.material = new VertexColorMaterial([]);
        if (color) this.material.setColor(color);
    }

    addPoint(vert: Vector2 | Vector3, color?: Color) {
        const newVert =
            vert.length < 3 ? vector3(vert[0] ?? 0, vert[1] ?? 0, 0) : (vert as Vector3);
        this.geometry.addVertex(newVert);
        this.material.addVertexColor(color ?? this.material.getColor());
        this.vertexCache.updated();
    }

    clear() {
        this.geometry.clear();
    }

    isWireframe() {
        return true;
    }
}

export class TraceLines3d extends SimulationElement3d {
    protected geometry: TraceLinesGeometry;

    constructor(color?: Color, maxLen?: number) {
        super(vector3(), vector3(), color);
        this.geometry = new TraceLinesGeometry(maxLen);
        this.material.setHasVertexColors(true);
    }

    addPoint(vert: Vector2 | Vector3, color?: Color) {
        const newVert =
            vert.length < 3 ? vector3(vert[0] ?? 0, vert[1] ?? 0, 0) : (vert as Vector3);
        this.geometry.addVertex(newVert);
        this.material.addVertexColor(color ?? this.material.getColor());
        this.vertexCache.updated();
    }

    isWireframe() {
        return true;
    }
}
