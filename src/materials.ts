import type { Texture } from './textures.js';
import { Color, color } from './utils.js';

export type TextureAssignment = { whileLoading?: 'hidden' | 'material' };

export class Material {
    private colorRevision = 0;
    /** Call after editing a returned Color or vertex-color array in place. */
    touchColors() {
        this.colorRevision++;
    }
    getColorRevision() {
        return this.colorRevision;
    }
    private texture: Texture | null = null;
    private whileLoading: 'material' | 'hidden' = 'material';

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

    protected color: Color;
    protected vertexColors: Color[];
    protected isVertexColors: boolean;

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

    isTransparent() {
        if (this.texture?.isTransparent()) return true;
        if (this.isVertexColors) {
            for (let i = 0; i < this.vertexColors.length; i++) {
                if (this.vertexColors[i].isTransparent()) return true;
            }

            return false;
        }

        return this.color.isTransparent();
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
