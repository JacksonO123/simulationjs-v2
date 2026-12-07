import { BasicMaterial, Simulation, Square, Texture, color, smoothStep, vector2 } from '../src';
import { backend } from './SETTINGS';

const sim = new Simulation('canvas', { backend });
sim.fitElement();

const tile = new Square(vector2(160, -160), 192, 192, color(255, 255, 255));
sim.add(tile);

// Make two local images so the example runs offline.
function pattern(stripes: boolean) {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 8;
    const ctx = canvas.getContext('2d')!;
    for (let y = 0; y < 8; y++) {
        for (let x = 0; x < 8; x++) {
            ctx.fillStyle = (stripes ? x : x + y) % 2 ? '#808080' : '#fff';
            ctx.fillRect(x, y, 1, 1);
        }
    }
    return canvas.toDataURL();
}

const checks = new Texture(pattern(false), { filter: 'nearest' });
const stripes = new Texture(pattern(true), { filter: 'nearest' });
tile.setTexture(checks);
sim.start();

const original = tile.getMaterial().clone();

const alternate = new BasicMaterial(color(255, 140, 60));
alternate.setTexture(stripes);

const button = document.querySelector<HTMLButtonElement>('#change')!;
let showStripes = true;

button.onclick = async () => {
    button.disabled = true;
    await tile.setMaterial(showStripes ? alternate : original, 1.2, smoothStep);
    showStripes = !showStripes;
    button.disabled = false;
};
