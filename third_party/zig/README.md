# zig 0.17.1

| Item | Recorded value |
| --- | --- |
| Name | zig |
| Version | 0.17.1 |
| URL | https://ziglang.org/download/ |
| Revision | 0.17.1 |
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
npm run build:target -- toolchain/zig@0.17.1
npm run review -- --target toolchain/zig@0.17.1
```

Review evidence is bound to the tree digest. The human compliance verdict is pending independent review.

Use the official source and native SDKs from the Zig download index. See src/README.md for compiler build requirements.
