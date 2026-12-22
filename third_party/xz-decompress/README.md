# xz-decompress 0.2.3

| Item | Recorded value |
| --- | --- |
| Name | xz-decompress |
| Version | 0.2.3 |
| URL | git+https://github.com/httptoolkit/xz-decompress.git |
| Revision | 02e7ec3ee164de24cd3d1baf76911dd0be68a7c0 |
| Update Mechanism | Explicit maintainer refresh and independent review |
| License | MIT |
| License File | [LICENSE](LICENSE) |
| Shipped in offline HTML | yes |
| Security Critical | yes (shipped code, conservatively classified) |
| Source provenance | upstream |
| Local Modifications | See upstream snapshot and any patches/ directory |

The offline HTML also includes the typed-array decoder in [prebuilt/](prebuilt/). It was produced from the locked npm WASM with Binaryen 110 (wasm-dis followed by wasm2js -O). The [receipt](prebuilt/source.json) locks the input, tool revision and output SHA-256. Each integrity-entry build verifies both decoder inputs. To reproduce the JavaScript, run `node build/xz-decoder.mjs /path/to/binaryen/bin` from the project root with the [archived Binaryen revision](../../binaryen/README.md). The existing [XZ Embedded and allocator notices](../../notices/xz-decompress.txt) apply to both forms.

The expanded files are in [src/](src/). Archive identity and exact submodule revisions, where available, are in [source.json](source.json). The build target, source tree SHA-256 and builder are in [build.json](build.json).

Run these commands from the project root.

```sh
npm run build:target -- vendor/xz-decompress@0.2.3
npm run review -- --target vendor/xz-decompress@0.2.3
```

Review evidence is bound to the tree digest. The human compliance verdict is pending independent review.
