import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import ts from 'typescript';
import type { PixelReport } from './pixels.ts';
import { once } from 'node:events';

async function browserPath() {
    if (process.env.CHROME_BIN) {
        await access(process.env.CHROME_BIN, constants.X_OK);
        return process.env.CHROME_BIN;
    }

    const candidates = [
        ...(process.platform === 'darwin'
            ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
            : []),
        ...(process.env.PATH ?? '')
            .split(process.platform === 'win32' ? ';' : ':')
            .filter(Boolean)
            .flatMap((directory) =>
                ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'].map(
                    (name) => join(directory, name)
                )
            )
    ];
    for (const path of candidates) {
        try {
            await access(path, constants.X_OK);
            return path;
        } catch (error) {
            if (!(
                error instanceof Error &&
                'code' in error &&
                typeof error.code === 'string' &&
                ['ENOENT', 'EACCES', 'ENOTDIR'].includes(error.code)
            ))
                throw error;
        }
    }
    throw new Error('Chrome or Chromium is required. Set CHROME_BIN to its executable path.');
}

async function runInBrowser(t: TestContext) {
    const executable = await browserPath();
    const profile = await mkdtemp(join(tmpdir(), 'simulationjs-pixels-'));
    t.after(() => rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

    let receive: (report: PixelReport) => void = () => {};
    const response = new Promise<PixelReport>((resolve) => {
        receive = resolve;
    });
    const recentRequests: string[] = [];
    const server = createServer(async (request, reply) => {
        const path = new URL(request.url ?? '/', 'http://localhost').pathname;
        recentRequests.push(`${request.method} ${path}`);
        if (recentRequests.length > 8) recentRequests.shift();
        try {
            if (request.method === 'POST' && path === '/__pixel_results') {
                let body = '';
                for await (const chunk of request) {
                    body += chunk;
                    assert.ok(body.length < 200_000, 'pixel report is too large');
                }
                receive(JSON.parse(body));
                reply.writeHead(204).end();
                return;
            }

            let file;
            if (path === '/test/browser/pixels.js') {
                file = new URL('./pixels.ts', import.meta.url);
            } else if (path === '/test/browser/index.html') {
                file = new URL(`../../${path.slice(1)}`, import.meta.url);
            } else if (/^\/dist\/(?:[a-z]+\/)*[a-zA-Z]+\.js$/.test(path)) {
                file = new URL(`../../${path.slice(1)}`, import.meta.url);
            } else if (path === '/wgpu-matrix.mjs') {
                file = new URL(import.meta.resolve('wgpu-matrix'));
            }
            if (request.method !== 'GET' || !file) {
                reply.writeHead(404).end();
                return;
            }
            const source = await readFile(file, 'utf8');
            const data =
                path === '/test/browser/pixels.js'
                    ? ts.transpileModule(source, {
                          compilerOptions: {
                              target: ts.ScriptTarget.ESNext,
                              module: ts.ModuleKind.ESNext
                          }
                      }).outputText
                    : source;
            reply
                .writeHead(200, {
                    'content-type': path.endsWith('.html') ? 'text/html' : 'text/javascript'
                })
                .end(data);
        } catch (error) {
            receive({ error: String(error) });
            reply.writeHead(500).end();
        }
    });
    t.after(() => {
        server.close();
        server.closeAllConnections();
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const { port } = address;
    const args = [
        '--headless',
        '--no-first-run',
        '--disable-background-networking',
        '--disable-component-update',
        '--enable-logging=stderr',
        '--disable-background-timer-throttling',
        '--disable-renderer-backgrounding',
        '--force-device-scale-factor=1',
        '--enable-unsafe-webgpu',
        `--user-data-dir=${profile}`
    ];
    if (process.env.SIMJS_SOFTWARE_GPU === '1') {
        args.push('--use-angle=swiftshader', '--enable-unsafe-swiftshader');
    }
    const browser = spawn(
        executable,
        [...args, `http://127.0.0.1:${port}/test/browser/index.html`],
        {
            stdio: ['ignore', 'ignore', 'pipe']
        }
    );
    let stderr = '';
    browser.stderr.setEncoding('utf8').on('data', (chunk) => {
        stderr = (stderr + chunk).slice(-3000);
    });
    const exited = new Promise((resolve) => {
        browser.once('exit', resolve);
        browser.once('error', resolve);
    });
    const failure = new Promise<never>((_, reject) => {
        browser.once('error', reject);
        browser.once('exit', (code, signal) =>
            reject(new Error(`Chrome exited (${code ?? signal})\n${stderr}`))
        );
    });

    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
        return await Promise.race([
            response,
            failure,
            new Promise<never>((_, reject) => {
                timeout = setTimeout(
                    () =>
                        reject(
                            new Error(
                                `Timed out waiting for pixel readback. Recent requests: ${recentRequests.join(', ')}\n${stderr}`
                            )
                        ),
                    25_000
                );
            })
        ]);
    } finally {
        clearTimeout(timeout);
        if (browser.pid && browser.exitCode === null && browser.signalCode === null) {
            browser.kill('SIGKILL');
        }
        browser.stderr.destroy();
        await exited;
    }
}

function expectedImage() {
    const image = [];
    for (let y = 0; y < 32; y++) {
        for (let x = 0; x < 32; x++) {
            if (x >= 4 && x < 8 && y < 4) {
                image.push(128, 128, 0, 255);
                continue;
            }
            if (x < 4 && y < 4) {
                const tile = [
                    [192, 255, 255, 255],
                    [0, 0, 0, 255],
                    [192, 0, 0, 255],
                    [0, 0, 255, 255]
                ];
                image.push(...tile[(y >= 2 ? 2 : 0) + (x >= 2 ? 1 : 0)]);
                continue;
            }
            const green = x >= 12 && x < 28 && y >= 10 && y < 26;
            const red = x >= 4 && x < 20 && y >= 6 && y < 22;
            image.push(...(green ? [0, 255, 0, 255] : red ? [255, 0, 0, 255] : [0, 0, 255, 255]));
        }
    }
    return image;
}

function comparePixels(actual: number[], expected: number[]) {
    assert.equal(actual.length, expected.length, 'RGBA byte count');
    for (let i = 0; i < actual.length; i += 4) {
        const pixel = actual.slice(i, i + 4);
        const reference = expected.slice(i, i + 4);
        assert.deepEqual(pixel, reference, `pixel (${(i / 4) % 32}, ${Math.floor(i / 128)})`);
    }
}

test('real WebGL2 and WebGPU render the expected scene byte-for-byte', async (t) => {
    const output = await runInBrowser(t);
    if ('error' in output) assert.fail(output.error);
    const expected = expectedImage();
    await t.test('WebGL2 matches the reference image', () => {
        assert.ok(output.webgl.pixels, output.webgl.error);
        comparePixels(output.webgl.pixels, expected);
    });
    await t.test('WebGPU matches the reference image', () => {
        assert.ok(output.webgpu.pixels, output.webgpu.error);
        comparePixels(output.webgpu.pixels, expected);
    });
    await t.test('both backends produce identical RGBA bytes', () => {
        assert.ok(output.webgl.pixels && output.webgpu.pixels, 'both backends must return pixels');
        comparePixels(output.webgpu.pixels, output.webgl.pixels);
    });
});
