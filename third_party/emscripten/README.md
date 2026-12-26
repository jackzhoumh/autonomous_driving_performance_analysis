# emscripten 7.0.5

| Item | Recorded value |
| --- | --- |
| Name | emscripten |
| Version | 7.0.5 |
| URL | https://github.com/emscripten-core/emscripten |
| Revision | 8a4769663e53a3b44b1da03809cb079b45e032a4 |
| Update Mechanism | Explicit maintainer refresh and independent review |
| License | See upstream license files |
| License File | [LICENSE](LICENSE) |
| Shipped in offline HTML | no |
| Security Critical | no (not shipped; supply chain reviewed separately) |
| Source provenance | upstream |
| Local Modifications | See upstream snapshot and any patches/ directory |

The expanded files are in [src/](src/). Archive identity and exact submodule revisions, where available, are in [source.json](source.json). The build target, source tree SHA-256 and builder are in [build.json](build.json).

Run these commands from the project root.

```sh
npm run build:target -- toolchain/emscripten@7.0.5
npm run review -- --target toolchain/emscripten@7.0.5
```

Review evidence is bound to the tree digest. The human compliance verdict is pending independent review.
