import {
    BasicMaterial,
    Simulation,
    Square,
    Texture,
    color,
    vector2,
    vector3,
    type BackendType
} from '../../dist/index.js';

const size = 32;
const background = [0, 0, 255] as const;

type FrameResult = { pixels: number[]; error?: never } | { error: string; pixels?: never };
export type PixelReport = Record<BackendType, FrameResult> | { error: string };

function canvas() {
    const element = document.createElement('canvas');
    element.width = size;
    element.height = size;
    element.style.width = `${size}px`;
    element.style.height = `${size}px`;
    document.body.append(element);
    return element;
}

async function rectangle(
    sim: Simulation,
    left: number,
    top: number,
    right: number,
    bottom: number,
    depth: number,
    rgba: [number, number, number, number]
) {
    const square = new Square(
        vector2((left + right) / 2, -(top + bottom) / 2),
        right - left,
        bottom - top,
        color(rgba[0], rgba[1], rgba[2], rgba[3] / 255)
    );
    await square.moveTo(vector3((left + right) / 2, -(top + bottom) / 2, depth));
    sim.add(square);
    return square;
}

async function render(backendType: BackendType, scene: (simulation: Simulation) => Promise<void>) {
    const target = canvas();
    const readback = canvas().getContext('2d', { willReadFrequently: true });
    if (!readback) throw new Error('Canvas 2D readback is unavailable');
    if (backendType === 'webgl' && !target.getContext('webgl2')) {
        throw new Error('WebGL2 is unavailable');
    }
    if (backendType === 'webgpu' && (!navigator.gpu || !target.getContext('webgpu'))) {
        throw new Error('WebGPU is unavailable');
    }

    const sim = new Simulation(target, { backend: backendType });
    const backend = sim.getBackend().as(backendType);
    sim.setBackground(color(...background));
    const originalInit = backend.init.bind(backend);
    let rejectFrame: (error: unknown) => void;
    backend.init = async (...args) => {
        try {
            await originalInit(...args);
        } catch (error) {
            rejectFrame(error);
            return;
        }
    };

    // Read the presented canvas before the browser discards the drawing buffer.
    // The independent 2D canvas converts both APIs to top-left RGBA bytes.
    const finished = new Promise<number[]>((resolve, reject) => {
        rejectFrame = reject;
        const originalFinish = backend.finishRender.bind(backend);
        let frame = 0;
        let first: ReturnType<Simulation['getScene']>[number];
        backend.finishRender = () => {
            try {
                originalFinish();
                // Let the initial packed layout settle, then overwrite and restore its first slot.
                frame++;
                if (frame < 3) return;
                if (frame === 3) {
                    first = sim.getScene()[0];
                    sim.remove(first, true);
                    return;
                }
                if (frame === 4) {
                    sim.add(first);
                    return;
                }
                sim.stop();
                readback.drawImage(target, 0, 0);
                const { data } = readback.getImageData(0, 0, size, size);
                resolve(Array.from(data));
            } catch (error) {
                reject(error);
            }
        };
    });

    await scene(sim);
    sim.start();
    let timer;
    try {
        return await Promise.race([
            finished,
            new Promise<never>((_, reject) => {
                timer = setTimeout(
                    () => reject(new Error(`${backendType} did not finish a frame`)),
                    8_000
                );
            })
        ]);
    } finally {
        clearTimeout(timer);
        sim.stop();
    }
}

async function run() {
    const scene = async (sim: Simulation) => {
        const tile = await rectangle(sim, 0, 0, 4, 4, -1, [192, 255, 255, 255]);
        tile.setTexture(
            Texture.from(
                new ImageData(
                    new Uint8ClampedArray([
                        255, 255, 255, 255, 0, 0, 0, 255, 255, 0, 0, 255, 255, 255, 255, 0
                    ]),
                    2,
                    2
                ),
                { filter: 'nearest' }
            )
        );
        const image = document.createElement('canvas');
        image.width = image.height = 1;
        const ctx = image.getContext('2d')!;
        ctx.fillStyle = '#00ff00';
        ctx.fillRect(0, 0, 1, 1);
        const loading = new Texture(image.toDataURL(), { alpha: 'opaque' });
        ctx.clearRect(0, 0, 1, 1);
        const automatic = new Texture(image.toDataURL());
        const blend = await rectangle(sim, 4, 0, 8, 4, -1, [255, 255, 255, 255]);
        blend.setTexture(loading, { whileLoading: 'hidden' });
        if (!blend.getMaterial().hidesWhileLoading()) throw new Error('Expected hidden fallback');
        const red = Texture.from(new ImageData(new Uint8ClampedArray([255, 0, 0, 255]), 1, 1));
        blend.setTexture(red);
        await Promise.all([loading.getPromise(), automatic.getPromise()]);
        if (
            !automatic.isTransparent() ||
            !(automatic.getUploadData().source instanceof Uint8Array)
        ) {
            throw new Error('Automatic alpha detection missed a transparent pixel');
        }
        automatic.dispose();
        if (blend.getMaterial().getTexture() !== red) throw new Error('Late load replaced texture');
        const target = new BasicMaterial(color(255, 255, 255));
        target.setTexture(loading);
        // Hold the transition at its midpoint for the frame readback.
        void blend.setMaterial(target, 1, () => 0.5);
        // The scene draws the near green shape first. The farther red shape must
        // respect its depth in the overlap even though it draws later.
        await rectangle(sim, 4, 6, 20, 22, -4, [255, 0, 0, 255]);
        await rectangle(sim, 12, 10, 28, 26, -2, [0, 255, 0, 255]);
    };
    const capture = async (type: BackendType): Promise<FrameResult> => {
        try {
            return { pixels: await render(type, scene) };
        } catch (error) {
            return { error: error instanceof Error ? error.message : String(error) };
        }
    };
    return { webgl: await capture('webgl'), webgpu: await capture('webgpu') };
}

const report = async (result: PixelReport) => {
    await fetch('/__pixel_results', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(result)
    });
};

window.addEventListener('error', (event) => {
    void report({ error: event.message });
});
window.addEventListener('unhandledrejection', (event) => {
    void report({ error: String(event.reason) });
});
await report(await run());
