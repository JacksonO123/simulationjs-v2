import type { Texture } from './textures.js';
import { Color, color } from './utils.js';

export type TextureAssignment = { whileLoading?: 'hidden' | 'material' };

export class Material {
    private colorRevision = 0;
    private texture: Texture | null = null;
    private whileLoading: 'material' | 'hidden' = 'material';
    protected color: Color;
    protected vertexColors: Color[];
    protected isVertexColors: boolean;

    touchColors() {
        this.colorRevision++;
    }

    getColorRevision() {
        return this.colorRevision;
    }

    setTexture(texture: Texture | null, options: TextureAssignment = {}) {
        this.texture = texture;
        this.whileLoading = options.whileLoading ?? 'material';
    }

    getTexture() {
        return this.texture;
    }

    getReadyTexture() {
        return this.texture?.isReady() ? this.texture : null;
    }

    hidesWhileLoading() {
        return this.whileLoading === 'hidden' && this.texture !== null && !this.texture.isReady();
    }

    constructor() {
        this.color = color();
        this.vertexColors = [];
        this.isVertexColors = false;
    }

    hasVertexColors() {
        return this.isVertexColors;
    }

    setHasVertexColors(hasColors: boolean) {
        this.touchColors();
        this.isVertexColors = hasColors;
    }

    getVertexColors() {
        return this.vertexColors;
    }

    getColor() {
        return this.color;
    }

    addVertexColor(color: Color) {
        this.touchColors();
        this.vertexColors.push(color);
    }

    setVertexColors(colors: Color[]) {
        this.touchColors();
        this.vertexColors = colors;
    }

    isTransparent(vertexCount = this.vertexColors.length) {
        if (this.texture?.isTransparent()) return true;
        if (!this.isVertexColors) return this.color.isTransparent();

        const count = Math.min(vertexCount, this.vertexColors.length);
        for (let i = 0; i < count; i++) {
            if ((this.vertexColors[i] ?? this.color).isTransparent()) return true;
        }
        return count < vertexCount && this.color.isTransparent();
    }

    setColor(color: Color) {
        this.touchColors();
        this.color = color;
    }

    clone() {
        const res = new Material();

        res.setTexture(this.texture, { whileLoading: this.whileLoading });
        res.setColor(this.color.clone());
        res.setVertexColors(this.vertexColors.map((color) => color.clone()));
        res.setHasVertexColors(this.isVertexColors);

        return res;
    }
}

export class BasicMaterial extends Material {
    constructor(color: Color) {
        super();

        this.color = color;
    }
}

export class VertexColorMaterial extends Material {
    constructor(colors: Color[]) {
        super();

        this.vertexColors = colors;
        this.isVertexColors = true;
    }
}
