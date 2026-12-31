# msedge-tts (vendored)

This directory contains the MIT-licensed `msedge-tts` 2.1.1 runtime files,
copied unmodified from the published npm package:

- Upstream: https://github.com/Migushthe2nd/MsEdgeTTS
- npm: https://www.npmjs.com/package/msedge-tts
- Copyright (c) 2023 Migushthe2nd
- License: MIT (see `LICENSE` in this directory)

`dist/*.js` and the TypeScript declarations are byte-for-byte copies of the
published package. The only packaging change is that `package.json` omits the
upstream `preinstall: only-allow pnpm` hook (this project installs with npm)
and omits upstream development scripts/devDependencies. Runtime dependencies
are declared in `package.json` so npm installs them for the companion process.

The desktop assistant only calls `MsEdgeTTS.setMetadata()` and `toFile()` to
synthesize speech. It does not modify the vendored source.

The desktop assistant's neural voice is optional; if the runtime is missing or
the online service is unavailable, it falls back to the local Windows voice.
