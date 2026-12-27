import { mat4, vec2, vec3 } from 'wgpu-matrix';
import {
    CircleGeometryParams,
    CubeGeometryParams,
    Spline2dGeometryParams,
    SquareGeometryParams,
    Vector2,
    Vector3,
    LineGeometryParams,
    TraceLinesParams,
    LerpFunc
} from './types.js';
import {
    Vertex,
    Color,
    interpolateColors,
    cloneBuf,
    cloneVectors,
    matrix4,
    transitionValues,
    vector2,
    vector2FromVector3,
    vector3,
    vector3FromVector2
} from './utils.js';
import { CubicBezierCurve2d, SplinePoint2d } from './graphics.js';
import {
    createIndexArray,
    lossyTriangulate,
    lossyTriangulateStrip,
    triangulateWireFrameOrder
} from './internalUtils.js';

export type EmptyParams = object;

export abstract class Geometry<T extends EmptyParams> {
    private subdivision = 0;
    private originalVertexCount = 0;
    // stores fractional indices for how far between two original vertices new vertex is
    private edgePositions: number[] | null = null;
    private subdivisionVertexLimit: number | null = null;
    // null if not animating, assumed to be at least the length of vertices
    private fromVertices: Vector3[] | null = null;
    private currentInterpolate = 0; // stops animating after 1
    private updated: boolean;
    protected wireframeOrder: number[];
    protected triangleOrder: number[];
    protected abstract params: T;
    protected vertices: Vector3[];
    protected boundsCenter: Vector3 | null = null;
    protected topology: 'list' | 'strip';
    private uvDirty = true;
    private uvSources: Vertex[] = [];
    protected uvs: Vector2[] = [];

    constructor(geometryType: 'list' | 'strip' = 'list') {
        this.vertices = [];
        this.topology = geometryType;
        this.updated = true;
        this.wireframeOrder = [];
        this.triangleOrder = [];
    }

    setUVSources(sources: Vertex[]) {
        this.uvSources = sources;
        this.uvDirty = true;
    }

    prepareUVs() {
        if (!this.uvDirty) return;
        this.uvDirty = false;
        if (this.vertices.every((_, i) => this.uvSources[i]?.hasUV())) {
            this.uvs = this.vertices.map((_, i) => this.uvSources[i].getUv());
            return;
        }

        const projected = this.projectForUVs();
        let minU = Infinity,
            minV = Infinity,
            maxU = -Infinity,
            maxV = -Infinity;
        for (const [u, v] of projected) {
            minU = Math.min(minU, u);
            maxU = Math.max(maxU, u);
            minV = Math.min(minV, v);
            maxV = Math.max(maxV, v);
        }
        this.uvs = projected.map(([u, v], i) => {
            const source = this.uvSources[i];
            if (source?.hasUV()) return source.getUv();
            return vector2((u - minU) / (maxU - minU || 1), (maxV - v) / (maxV - minV || 1));
        });
    }

    protected projectForUVs(): (Vector2 | Vector3)[] {
        return this.vertices;
    }

    getUV(index: number) {
        return this.uvs[index];
    }

    getOriginalVertexCount() {
        return this.edgePositions ? this.originalVertexCount : this.vertices.length;
    }

    getVertexColor(index: number, colors: Color[], fallback: Color) {
        const position = this.edgePositions?.[index] ?? index;
        const start = Math.floor(position);
        const from = colors[start] ?? fallback;

        if (start === position || colors.length === 0) return from;

        const to = colors[(start + 1) % this.originalVertexCount] ?? fallback;
        return interpolateColors([from, to], position - start);
    }

    getTopology() {
        return this.topology;
    }

    computeVertices() {}

    compute() {
        this.boundsCenter = null;
        this.uvDirty = true;
        this.computeVertices();
        this.updated = false;

        const wasSubdivided = this.edgePositions !== null;
        this.originalVertexCount = this.vertices.length;
        this.edgePositions = null;
        const explicitUVs = this.subdivision > 0 && this.uvSources.some((source) => source.hasUV());
        if (explicitUVs) this.prepareUVs();

        for (let level = 0; level < this.subdivision; level++) {
            const points = this.vertices;
            const additions = Math.min(
                points.length,
                (this.subdivisionVertexLimit ?? Infinity) - points.length
            );

            if (points.length < 2 || additions <= 0) break;

            const refined: Vector3[] = [];
            const positions: number[] = [];
            const uvs: Vector2[] = [];

            for (let i = 0; i < points.length; i++) {
                const start = this.edgePositions?.[i] ?? i;

                refined.push(points[i]);
                positions.push(start);

                if (explicitUVs) uvs.push(this.uvs[i]);

                if (i < additions) {
                    const next = (i + 1) % points.length;
                    const end =
                        next === 0
                            ? this.originalVertexCount
                            : (this.edgePositions?.[next] ?? next);

                    refined.push(vec3.lerp(points[i], points[next], 0.5));
                    positions.push((start + end) / 2);

                    if (explicitUVs) uvs.push(vec2.lerp(this.uvs[i], this.uvs[next], 0.5));
                }
            }

            this.vertices = refined;
            this.edgePositions = positions;

            if (explicitUVs) this.uvs = uvs;
        }

        // handle animation

        if (this.fromVertices) {
            const initialFrom = cloneVectors(this.fromVertices);
            const changes: Vector3[] = [];

            for (let i = 0; i < this.vertices.length; i++) {
                const from = initialFrom[i];
                const to = this.vertices[i];
                const diff = cloneBuf(to);
                vec3.sub(diff, from, diff);
                changes.push(diff);
            }

            for (let i = this.vertices.length; i < initialFrom.length; i++) {
                const from = initialFrom[i];
                const to = this.vertices[this.vertices.length - 1];
                const diff = cloneBuf(to);
                vec3.sub(diff, from, diff);
                changes.push(diff);
            }

            for (let i = 0; i < initialFrom.length; i++) {
                const diff = changes[i];
                vec3.mulScalar(diff, this.currentInterpolate, diff);
                vec3.add(initialFrom[i], diff, initialFrom[i]);
            }

            this.vertices = initialFrom;
        }

        if (this.fromVertices || this.subdivision > 0 || wasSubdivided) this.triangulate();
    }

    triangulate() {
        this.wireframeOrder = triangulateWireFrameOrder(this.vertices.length);

        const indexArray = createIndexArray(this.vertices.length);
        if (this.topology === 'list') {
            this.triangleOrder = lossyTriangulate(indexArray).flat();
        } else {
            this.triangleOrder = lossyTriangulateStrip(indexArray);
        }
    }

    setSubdivisions(num: number, vertexLimit?: number) {
        if (num === Infinity && vertexLimit === undefined) {
            throw new RangeError('Unbounded subdivision');
        }

        if (num !== Infinity && (!Number.isSafeInteger(num) || num < 0)) {
            throw new RangeError('Invalid subdivision count');
        }

        if (vertexLimit !== undefined) this.setSubdivisionVertexLimit(vertexLimit);
        this.subdivision = num;
    }

    clearSubdivisions() {
        this.subdivision = 0;
        this.clearSubdivisionVertexLimit();
    }

    setSubdivisionVertexLimit(limit: number) {
        if (!Number.isSafeInteger(limit) || limit <= 0) {
            throw new RangeError('Invalid subdivision vertex limit');
        }
        this.subdivisionVertexLimit = limit;
    }

    clearSubdivisionVertexLimit() {
        if (this.subdivision === Infinity) this.subdivision = 0;
        this.subdivisionVertexLimit = null;
    }

    animateFrom(fromVertices: Vector3[], t: number, f?: LerpFunc) {
        this.fromVertices = fromVertices;

        // ensure at least the length of vertices
        if (fromVertices.length < this.vertices.length) {
            const initialLen = fromVertices.length;

            for (let i = 0; i < this.vertices.length - initialLen; i++) {
                const last = cloneBuf(fromVertices[fromVertices.length - 1]);
                this.fromVertices.push(last);
            }
        }

        return transitionValues(
            (p) => {
                this.currentInterpolate += p;
                this.updated = true;
            },
            () => {
                this.currentInterpolate = 0;
                this.fromVertices = null;
                this.updated = true;
            },
            t,
            f
        );
    }

    getIndexes(wireframe: boolean) {
        return wireframe ? this.wireframeOrder : this.triangleOrder;
    }

    getBoundsCenter() {
        if (this.boundsCenter) return this.boundsCenter;
        const first = this.vertices[0];
        if (!first) return vector3();

        const min = cloneBuf(first);
        const max = cloneBuf(first);
        for (const point of this.vertices) {
            vec3.min(min, point, min);
            vec3.max(max, point, max);
        }
        this.boundsCenter = vec3.lerp(min, max, 0.5);
        return this.boundsCenter;
    }

    getVertices() {
        return this.vertices;
    }

    invalidate() {
        this.updated = true;
    }

    hasUpdated() {
        return this.updated;
    }
}

export class PlaneGeometry extends Geometry<EmptyParams> {
    protected params = {};
    private points: Vector3[];

    constructor(vertices: Vector3[]) {
        super('strip');
        this.points = vertices;
        this.compute();
    }

    protected projectForUVs() {
        const origin = this.points[0];
        const second = this.points.find((point) => vec3.distance(point, origin) > 0);
        if (!second) return super.projectForUVs();

        const edge = vec3.sub(second, origin);
        let normal = vector3();
        for (const point of this.points) {
            const candidate = vec3.cross(edge, vec3.sub(point, origin));
            if (vec3.lengthSq(candidate) > vec3.lengthSq(normal)) normal = candidate;
        }
        if (vec3.lengthSq(normal) === 0) return super.projectForUVs();

        const u = vec3.divScalar(edge, vec3.length(edge));
        const perpendicular = vec3.cross(normal, u);
        const v = vec3.divScalar(perpendicular, vec3.length(perpendicular));
        return this.vertices.map((point) => {
            const offset = vec3.sub(point, origin);
            return vector2(vec3.dot(offset, u), vec3.dot(offset, v));
        });
    }

    updateVertices(vertices: Vector3[]) {
        this.points = vertices;
        this.compute();
    }

    computeVertices() {
        this.vertices = [...this.points];
        this.triangulate();
    }
}

export class CubeGeometry extends Geometry<CubeGeometryParams> {
    protected params: CubeGeometryParams;
    protected wireframeOrder = [0, 1, 2, 3, 0, 2, 6, 5, 1, 6, 7, 4, 5, 7, 3, 4, 0, 5, 6, 3];
    // oxfmt-ignore
    protected triangleOrder = [
    0, 1, 2, 2, 3 ,0,
    6, 5, 4, 7, 6, 4,
    4, 1, 0, 1, 4, 5,
    2, 1, 5, 5, 6, 2,
    0, 3, 4, 7, 4, 3,
    3, 6, 7, 6, 3, 2
  ];

    // Each cube corner has three UVs, one for each face that meets there.
    readonly faceCorners = [0, 1, 2, 3, 5, 4, 7, 6, 4, 5, 1, 0, 1, 5, 6, 2, 4, 0, 3, 7, 3, 2, 6, 7];
    readonly faceIndices = Array.from({ length: 6 }, (_, face) =>
        [0, 1, 2, 2, 3, 0].map((i) => face * 4 + i)
    ).flat();

    constructor(width: number, height: number, depth: number) {
        super();

        this.params = {
            width,
            height,
            depth
        };

        this.computeVertices();
    }

    setWidth(width: number) {
        this.params.width = width;
        this.invalidate();
    }

    setHeight(height: number) {
        this.params.height = height;
        this.invalidate();
    }

    setDepth(depth: number) {
        this.params.depth = depth;
        this.invalidate();
    }

    computeVertices() {
        const { width, height, depth } = this.params;

        this.vertices = [
            // front face
            vector3(-width / 2, -height / 2, depth / 2),
            vector3(width / 2, -height / 2, depth / 2),
            vector3(width / 2, height / 2, depth / 2),
            vector3(-width / 2, height / 2, depth / 2),

            // back face
            vector3(-width / 2, -height / 2, -depth / 2),
            vector3(width / 2, -height / 2, -depth / 2),
            vector3(width / 2, height / 2, -depth / 2),
            vector3(-width / 2, height / 2, -depth / 2)
        ];
    }

    updateSize(width: number, height: number, depth: number) {
        this.params.width = width;
        this.params.height = height;
        this.params.depth = depth;
        this.invalidate();
    }
}

export class SquareGeometry extends Geometry<SquareGeometryParams> {
    protected wireframeOrder = [0, 1, 2, 3, 0, 2];
    protected triangleOrder = [0, 3, 1, 2];
    protected params: SquareGeometryParams;

    constructor(width: number, height: number) {
        super('strip');

        this.params = {
            width,
            height
        };

        this.computeVertices();
    }

    setWidth(width: number) {
        this.params.width = width;
        this.invalidate();
    }

    setHeight(height: number) {
        this.params.height = height;
        this.invalidate();
    }

    computeVertices(): void {
        this.vertices = [
            vector3(-this.params.width / 2, this.params.height / 2),
            vector3(this.params.width / 2, this.params.height / 2),
            vector3(this.params.width / 2, -this.params.height / 2),
            vector3(-this.params.width / 2, -this.params.height / 2)
        ];
    }
}

export class BlankGeometry extends Geometry<EmptyParams> {
    protected params = {};

    constructor() {
        super();
    }
}

export class CircleGeometry extends Geometry<CircleGeometryParams> {
    protected params: CircleGeometryParams;

    constructor(radius: number, detail: number) {
        super('strip');

        this.params = { radius, detail };

        this.computeVertices();
    }

    setDetail(detail: number) {
        this.params.detail = detail;
        this.invalidate();
    }

    getDetail() {
        return this.params.detail;
    }

    setRadius(radius: number) {
        this.params.radius = radius;
        this.invalidate();
    }

    getRadius() {
        return this.params.radius;
    }

    computeVertices() {
        const vertices: Vector3[] = [];
        const rotationInc = (Math.PI * 2) / this.params.detail;

        const mat = matrix4();

        for (let i = 0; i < this.params.detail; i++) {
            mat4.identity(mat);
            mat4.rotateZ(mat, -rotationInc * i + Math.PI / 2, mat);

            const vec = vector3(this.params.radius);

            vec3.transformMat4(vec, mat, vec);

            vertices.push(vector3(vec[0], vec[1], vec[2]));
        }

        this.vertices = vertices;

        this.triangulate();
    }
}

export class OutlineCircleGeometry extends CircleGeometry {
    triangulate() {
        super.triangulate();
        this.wireframeOrder = createIndexArray(this.vertices.length);
        if (this.wireframeOrder.length > 0) this.wireframeOrder.push(0);
    }
}

export class Spline2dGeometry extends Geometry<Spline2dGeometryParams> {
    protected params: Spline2dGeometryParams;

    constructor(points: SplinePoint2d[], thickness: number, detail: number) {
        super('strip');

        this.params = {
            points: points,
            curves: [],
            distance: 0,
            detail: detail,
            interpolateStart: 0,
            interpolateLimit: 1,
            thickness: thickness,
            vertexInterpolations: [],
            curveVertexIndices: []
        };

        this.computeCurves();
        this.computeVertices();
    }

    updateInterpolationStart(start: number) {
        this.params.interpolateStart = Math.min(1, Math.max(0, start));
        this.invalidate();
    }

    updateInterpolationLimit(limit: number) {
        this.params.interpolateLimit = Math.min(1, Math.max(0, limit));
        this.invalidate();
    }

    getInterpolationStart() {
        return this.params.interpolateStart;
    }

    getInterpolationLimit() {
        return this.params.interpolateLimit;
    }

    getDistance() {
        return this.params.distance;
    }

    getPoints() {
        return this.params.points;
    }

    updatePoint(pointIndex: number, newPoint: SplinePoint2d) {
        if (pointIndex < 0 && pointIndex >= this.params.points.length) return;

        const start = newPoint.getStart();
        const end = newPoint.getEnd();
        const [startControl, endControl] = newPoint.getControls();
        const rawControls = newPoint.getRawControls();

        vec3.add(end.getPos(), rawControls[1], endControl);

        if (start && startControl) {
            vec3.add(start.getPos(), rawControls[0], startControl);
        }

        this.params.points[pointIndex] = newPoint;
        this.invalidate();
        this.computeCurves();
    }

    updateThickness(thickness: number) {
        this.params.thickness = thickness;
        this.invalidate();
    }

    getCurves() {
        return this.params.curves;
    }

    getVertexInterpolations() {
        return this.params.vertexInterpolations;
    }

    getCurveVertexIndices() {
        return this.params.curveVertexIndices;
    }

    private computeCurves() {
        this.params.curves = [];
        this.params.distance = 0;

        for (let i = 0; i < this.params.points.length; i++) {
            let prevControl = null;
            let prevColor: Color | null = null;

            const point = this.params.points[i];
            const previous = point.getStart() ? undefined : this.params.points[i - 1];
            if (previous) {
                prevControl = cloneBuf(previous.getRawControls()[1]);
                vec2.negate(prevControl, prevControl);
                prevColor = previous.getEnd().getColor();
            }

            const bezierPoints = point.getVectorArray(
                previous ? vector2FromVector3(previous.getEnd().getPos()) : null,
                prevControl
            );

            const curve = new CubicBezierCurve2d(
                bezierPoints as [Vector2, Vector2, Vector2, Vector2],
                point.getDetail(),
                point.getColors(prevColor)
            );

            this.params.distance += curve.getLength();
            this.params.curves.push(curve);
        }
    }

    computeVertices() {
        this.vertices = [];
        this.params.vertexInterpolations = [];
        this.params.curveVertexIndices = [];

        const verticesTop: Vector3[] = [];
        const verticesBottom: Vector3[] = [];

        let currentDistance = 0;
        let interpolationStarted = false;

        outer: for (let i = 0; i < this.params.curves.length; i++) {
            const detail = this.params.curves[i].getDetail() ?? this.params.detail;
            const step = 1 / detail;

            const distanceRatio = currentDistance / this.params.distance;
            if (distanceRatio > this.params.interpolateLimit) break;

            const curveLength = this.params.curves[i].getLength();
            currentDistance += curveLength;
            const sectionRatio = curveLength / this.params.distance;

            let curveVertexIndexSet = i === 0;

            for (let j = 0; j < detail + 1; j++) {
                let currentInterpolation = step * j;
                let atLimit = false;

                if (step * j * sectionRatio + distanceRatio > this.params.interpolateLimit) {
                    atLimit = true;
                    currentInterpolation =
                        (this.params.interpolateLimit - distanceRatio) / sectionRatio;
                }

                if (
                    currentInterpolation * sectionRatio + distanceRatio <
                    this.params.interpolateStart
                ) {
                    continue;
                }

                if (!interpolationStarted) {
                    interpolationStarted = true;
                    currentInterpolation =
                        (this.params.interpolateStart - distanceRatio) / sectionRatio;
                    j--;
                }

                if (!curveVertexIndexSet) {
                    this.params.curveVertexIndices.push(verticesTop.length);
                    curveVertexIndexSet = true;
                }

                const [point2d, slope] =
                    this.params.curves[i].interpolateSlope(currentInterpolation);
                const point = vector3FromVector2(point2d);

                const normal = vector2(-slope[1], slope[0]);
                vec2.normalize(normal, normal);
                vec2.scale(normal, this.params.thickness / 2, normal);

                this.params.vertexInterpolations.push(currentInterpolation);

                const vertTop = vector3(point[0] + normal[0], point[1] + normal[1]);
                verticesTop.push(vertTop);

                const vertBottom = vector3(point[0] - normal[0], point[1] - normal[1]);
                verticesBottom.unshift(vertBottom);

                if (atLimit) {
                    break outer;
                }
            }
        }

        this.vertices = verticesTop.concat(verticesBottom);
        this.triangulate();
    }
}

export class Line2dGeometry extends Geometry<LineGeometryParams> {
    protected wireframeOrder = [0, 1, 2, 3, 0, 2];
    protected triangleOrder = [0, 3, 1, 2];
    protected params: LineGeometryParams;

    constructor(pos: Vector3, to: Vector3, thickness: number) {
        super('strip');

        this.params = {
            pos,
            to,
            thickness
        };
    }

    computeVertices() {
        const normal = vector2(-this.params.to[1], this.params.to[0]);
        vec2.normalize(normal, normal);
        vec2.scale(normal, this.params.thickness, normal);

        this.vertices = [
            vector3(-normal[0], -normal[1]),
            vector3(normal[0], normal[1]),
            vector3(this.params.to[0] + normal[0], this.params.to[1] + normal[1]),
            vector3(this.params.to[0] - normal[0], this.params.to[1] - normal[1])
        ];
    }
}

export class Line3dGeometry extends Geometry<LineGeometryParams> {
    protected wireframeOrder = [0, 1, 2, 3, 0, 2];
    protected triangleOrder = [0, 3, 1, 2];
    protected params: LineGeometryParams;

    constructor(pos: Vector3, to: Vector3, thickness: number) {
        super('strip');

        this.params = {
            pos,
            to,
            thickness
        };
    }

    computeVertices() {
        const normal = vector2(-this.params.to[1], this.params.to[0]);
        vec2.normalize(normal, normal);
        vec2.scale(normal, this.params.thickness / 2, normal);

        this.vertices = [
            vector3(-normal[0], -normal[1]),
            vector3(normal[0], normal[1]),
            vector3(
                this.params.to[0] + normal[0],
                this.params.to[1] + normal[1],
                this.params.to[2]
            ),
            vector3(this.params.to[0] - normal[0], this.params.to[1] - normal[1], this.params.to[2])
        ];
    }
}

export class PolygonGeometry extends Geometry<EmptyParams> {
    protected params = {};
    private points: Vector3[];

    getControlPoints() {
        return this.points;
    }

    constructor(vertices: Vector3[]) {
        super('strip');

        this.points = vertices;
        this.computeVertices();
    }

    triangulate() {
        const points = this.vertices;
        const cross = (a: number, b: number, c: number) =>
            (points[b][0] - points[a][0]) * (points[c][1] - points[a][1]) -
            (points[b][1] - points[a][1]) * (points[c][0] - points[a][0]);
        let area = 0;
        for (let i = 0; i < points.length; i++) {
            const a = points[i],
                b = points[(i + 1) % points.length];
            area += a[0] * b[1] - a[1] * b[0];
        }
        const winding = Math.sign(area);
        const remaining = points.map((_, i) => i);
        const convex = remaining.every(
            (i) =>
                winding *
                    cross((i + points.length - 1) % points.length, i, (i + 1) % points.length) >=
                0
        );
        this.topology = convex ? 'strip' : 'list';
        if (convex) {
            super.triangulate();
            return;
        }
        this.wireframeOrder = [...remaining, 0];
        this.triangleOrder = [];
        while (remaining.length > 2) {
            const ear = remaining.findIndex((b, i) => {
                const a = remaining[(i + remaining.length - 1) % remaining.length];
                const c = remaining[(i + 1) % remaining.length];
                if (cross(a, b, c) * winding <= 0) return false;
                return !remaining.some(
                    (p) =>
                        p !== a &&
                        p !== b &&
                        p !== c &&
                        cross(a, b, p) * winding >= 0 &&
                        cross(b, c, p) * winding >= 0 &&
                        cross(c, a, p) * winding >= 0
                );
            });
            if (ear < 0) break; // Degenerate or self-intersecting contour.
            this.triangleOrder.push(
                remaining[(ear + remaining.length - 1) % remaining.length],
                remaining[ear],
                remaining[(ear + 1) % remaining.length]
            );
            remaining.splice(ear, 1);
        }
    }

    computeVertices() {
        this.vertices = this.points;
        this.triangulate();
    }
}

export class TraceLinesGeometry extends Geometry<TraceLinesParams> {
    protected params: TraceLinesParams;

    constructor(maxLen?: number) {
        super('strip');

        this.params = {
            maxLength: maxLen ?? null
        };
    }

    triangulate() {}

    getVertexCount() {
        return this.vertices.length;
    }

    // oxlint-disable-next-line no-unused-vars
    getOrder(_: boolean): readonly [Vector3[], number[]] {
        return [this.vertices, this.wireframeOrder];
    }

    addVertex(vert: Vector3) {
        this.boundsCenter = null;
        this.vertices.push(vert);
        if (this.params.maxLength && this.vertices.length > this.params.maxLength) {
            this.vertices.shift();
        } else {
            this.wireframeOrder.push(this.wireframeOrder.length);
        }
    }

    clear() {
        this.boundsCenter = null;
        this.vertices = [];
        this.wireframeOrder = [];
    }
}
