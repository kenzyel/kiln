# Kiln

Kiln is a local-first AI desktop studio for chat, coding, and creative media workflows. This repository contains the current **v0.2.0** source snapshot, including the current working-tree changes, without the earlier local Git history.

## Current source

- React, TypeScript, Vite and Tauri 2 desktop interface.
- Rust backend for local AI engines, model catalog, chat, code workspace, media and voice.
- Pandu desktop interaction adapter in `pandu-engine/`, built against the vendored DeskDive source.
- Frontend and Rust tests, application icons, and UI assets.

## Development

Install Node.js/npm, Rust toolchain, and the Tauri 2 Windows prerequisites (including the MSVC build tools). Then:

```sh
npm ci
npm run build
npm test
```

For Windows desktop development, the Pandu adapter uses the locked Rust dependency set. The project's `npm run build:pandu` builds it offline once Cargo dependencies are cached. `npm run tauri dev` starts the desktop application; the source also contains the Windows updater workflow in `npm run update:kiln`. Models and user profile data must be obtained/configured separately and are not included.

## Third-party attribution

DeskDive 0.4.2 is vendored under `vendor/deskdive/` and is licensed under MIT OR Apache-2.0. Its license texts, NOTICE, bundled third-party notices, and source are retained. The localhost TLS fixtures and synthetic credential strings in its tests are for testing only; no user credentials or application database are included. See `vendor/deskdive/KILN.md` for integration notes.

The Kiln application itself has no public license declared in this private repository. Third-party code retains its respective licenses.
