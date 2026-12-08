# ieee754 1.2.1

| Item | Recorded value |
| --- | --- |
| Name | ieee754 |
| Version | 1.2.1 |
| URL | git://github.com/feross/ieee754.git |
| Revision | b60d148be9cad718f9ff007c211c2427cdc180a4 |
| Update Mechanism | Explicit maintainer refresh and independent review |
| License | BSD-3-Clause |
| License File | [LICENSE](LICENSE) |
| Shipped in offline HTML | yes |
| Security Critical | yes (shipped code, conservatively classified) |
| Source provenance | upstream |
| Local Modifications | See upstream snapshot and any patches/ directory |

The expanded files are in [src/](src/). Archive identity and exact submodule revisions, where available, are in [source.json](source.json). The build target, source tree SHA-256 and builder are in [build.json](build.json).

Run these commands from the project root.

```sh
npm run build:target -- vendor/ieee754@1.2.1
npm run review -- --target vendor/ieee754@1.2.1
```

Review evidence is bound to the tree digest. The human compliance verdict is pending independent review.
