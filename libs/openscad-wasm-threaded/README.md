# Threaded OpenSCAD WASM

This directory contains the Web-only OpenSCAD runtime compiled with Emscripten
pthreads and the Manifold oneTBB backend. It is a checked-in runtime library so
deployments do not need Docker or an OpenSCAD source build. The normal Web
dependency installation and frontend build are still required.

The runtime is copied to `apps/web/public/openscad-threaded` before Web dev and
production builds by `scripts/sync-threaded-openscad-wasm.mjs`.
Vite then includes the files at `dist/openscad-threaded/` without transforming
their names: the Emscripten module loads both its WASM and pthread workers by
relative URL. Production must continue to serve the existing COOP/COEP headers.

The generated Web copy is ignored by Git; this directory is the canonical
versioned library. Changes here trigger Web deployment through the normal CI
change detector. `COPYING` preserves OpenSCAD's upstream license text. Source
revisions are recorded in `manifest.json`; the build recipe and local patches
are in `scripts/build-threaded-openscad-wasm.sh` and `scripts/openscad-wasm/`.

The artifact was built from the pinned revisions in `manifest.json` and checked
with:

```bash
npm run test:threaded-openscad -- http://localhost:5173
```

The browser smoke test checks the real application worker, identical 1/2/4-thread
geometry, and cancellation followed by a successful rerender. It does not
measure how many threads actively execute geometry operations.

To update the library, run the build script (Docker is needed only for this
step), which defaults to `verified: false`. Restart Web dev to stage the new
files and repeat browser validation before marking the library manifest
`verified: true`. Commit the JavaScript, WASM and manifest together. The script
also supports `OPENSCAD_WASM_OUTPUT_DIR` for separate candidate builds.
