# lz4 4.4.5

| Item | Recorded value |
| --- | --- |
| Name | lz4 |
| Version | 4.4.5 |
| URL | https://github.com/python-lz4/python-lz4 |
| Revision | See the source archive digest in source.json |
| Update Mechanism | Explicit maintainer refresh and independent review |
| License | BSD-3-Clause |
| License File | [LICENSE](LICENSE) |
| Shipped in offline HTML | no |
| Security Critical | no (not shipped; supply chain reviewed separately) |
| Source provenance | upstream |
| Local Modifications | See upstream snapshot and any patches/ directory |

The expanded files are in [src/](src/). Archive identity and exact submodule revisions, where available, are in [source.json](source.json). The build target, source tree SHA-256 and builder are in [build.json](build.json).

Run these commands from the project root.

```sh
npm run build:target -- vendor/python-lz4@4.4.5
npm run review -- --target vendor/python-lz4@4.4.5
```

Review evidence is bound to the tree digest. The human compliance verdict is pending independent review.

CPython 3.15 wheels are built with tools/vendor/lz4_wheel.py and liblz4 1.12.0. See projectBuild for SDK identities.
