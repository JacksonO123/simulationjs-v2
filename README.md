# SimulationJS v2

SimulationJS is a graphics library with simple easy to use APIs. Version 2 hopes to improve 2d/3d graphics and boost performance by using webgpu or webgl2 under the hood.

Watch a quick demo

[![Watch a quick demo](https://img.youtube.com/vi/RkgLstvSNGI/hqdefault.jpg)](https://www.youtube.com/watch?v=RkgLstvSNGI)

**Documentation at 1.0.0**

## Testing

With Node.js 22.18 or newer, install the project dependencies and run:

```sh
npm test               # Build, check public declarations, and run all tests
npm run test:unit      # Run the Node tests and declaration checks without Chrome
npm run test:pixels    # Run the Chrome pixel tests on their own
npm run test:coverage  # Report coverage from the Node suite
npm run test:demo      # Serve the interactive demos at http://localhost:3000
```

The pixel tests require Chrome or Chromium with WebGL2 and WebGPU available. Set
`CHROME_BIN` if the executable is outside the default macOS install location or
your PATH. Set `SIMJS_SOFTWARE_GPU=1` to request SwiftShader on headless systems
without a hardware GPU. The runner uses an isolated Chrome profile and a temporary
loopback server. It checks each backend against an independently specified RGBA
image and then compares the two outputs byte for byte. The reference scene uses
opaque colors and pixel-aligned edges to make the exact comparison reproducible.

The runtime tests and helpers are TypeScript and import the compiled library from
`dist`. Node executes the test files using native type stripping. The
`test:types` command runs `tsc --noEmit` over the runtime tests, browser fixture,
and public declaration tests. The browser runner serves JavaScript compiled from
the TypeScript fixture.

By _Jackson Otto_
