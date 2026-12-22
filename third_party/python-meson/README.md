# meson 1.12.1

| Item | Recorded value |
| --- | --- |
| Name | meson |
| Version | 1.12.1 |
| URL | https://mesonbuild.com, https://github.com/mesonbuild/meson |
| Revision | See the source archive digest in source.json |
| Update Mechanism | Explicit maintainer refresh and independent review |
| License | Apache License, Version 2.0 |
| License File | [LICENSE](LICENSE) |
| Shipped in offline HTML | no |
| Security Critical | no (not shipped; supply chain reviewed separately) |
| Source provenance | upstream |
| Local Modifications | See upstream snapshot and any patches/ directory |

The expanded files are in [src/](src/). Archive identity and exact submodule revisions, where available, are in [source.json](source.json). The build target, source tree SHA-256 and builder are in [build.json](build.json).

Run these commands from the project root.

```sh
npm run build:target -- vendor/python-meson@1.12.1
npm run review -- --target vendor/python-meson@1.12.1
```

Review evidence is bound to the tree digest. The human compliance verdict is pending independent review.
