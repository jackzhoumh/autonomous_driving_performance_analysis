# zstandard 1.5.7

| Item | Recorded value |
| --- | --- |
| Name | zstandard |
| Version | 1.5.7 |
| URL | https://github.com/meta/zstd |
| Revision | v1.5.7 |
| Update Mechanism | Explicit maintainer refresh and independent review |
| License | See upstream license files |
| License File | [LICENSE](LICENSE) |
| Shipped in offline HTML | yes |
| Security Critical | yes (shipped code, conservatively classified) |
| Source provenance | upstream |
| Local Modifications | See upstream snapshot and any patches/ directory |

The expanded files are in [src/](src/). Archive identity and exact submodule revisions, where available, are in [source.json](source.json). The build target, source tree SHA-256 and builder are in [build.json](build.json).

Run these commands from the project root.

```sh
npm run build:target -- vendor/zstandard@1.5.7
npm run review -- --target vendor/zstandard@1.5.7
```

Review evidence is bound to the tree digest. The human compliance verdict is pending independent review.
