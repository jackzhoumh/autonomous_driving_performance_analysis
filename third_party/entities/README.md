# entities 9.0.0

| Item | Recorded value |
| --- | --- |
| Name | entities |
| Version | 9.0.0 |
| URL | https://github.com/fb55/entities |
| Revision | a007e7256d47924f43389e3eaf66d2825f6773ef |
| Update Mechanism | Explicit maintainer refresh and independent review |
| License | BSD-2-Clause |
| License File | [LICENSE](LICENSE) |
| Shipped in offline HTML | no |
| Security Critical | no (not shipped; supply chain reviewed separately) |
| Source provenance | upstream |
| Local Modifications | See upstream snapshot and any patches/ directory |

The expanded files are in [src/](src/). Archive identity and exact submodule revisions, where available, are in [source.json](source.json). The build target, source tree SHA-256 and builder are in [build.json](build.json).

Run these commands from the project root.

```sh
npm run build:target -- vendor/entities@9.0.0
npm run review -- --target vendor/entities@9.0.0
```

Review evidence is bound to the tree digest. The human compliance verdict is pending independent review.
