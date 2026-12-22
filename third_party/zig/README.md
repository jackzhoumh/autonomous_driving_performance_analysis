# zig 0.15.2

| Item | Recorded value |
| --- | --- |
| Name | zig |
| Version | 0.15.2 |
| URL | https://github.com/ziglang/zig |
| Revision | e4cbd752c8c05f131051f8c873cff7823177d7d3 |
| Update Mechanism | Explicit maintainer refresh and independent review |
| License | MIT and bundled notices |
| License File | [LICENSE](LICENSE) |
| Shipped in offline HTML | no |
| Security Critical | no (not shipped; supply chain reviewed separately) |
| Source provenance | upstream |
| Local Modifications | See upstream snapshot and any patches/ directory |

The expanded files are in [src/](src/). Archive identity and exact submodule revisions, where available, are in [source.json](source.json). The build target, source tree SHA-256 and builder are in [build.json](build.json).

Run these commands from the project root.

```sh
npm run build:target -- toolchain/zig@0.15.2
npm run review -- --target toolchain/zig@0.15.2
```

Review evidence is bound to the tree digest. The human compliance verdict is pending independent review.

Platform verification uses the official SDKs listed in source.json. Building the compiler from source uses CMake and matching LLVM, Clang and LLD 20.x development libraries. [Upstream instructions](src/README.md#building-from-source).
