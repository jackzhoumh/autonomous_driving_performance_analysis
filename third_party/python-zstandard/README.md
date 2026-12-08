# zstandard 0.25.0

| Item | Recorded value |
| --- | --- |
| Name | zstandard |
| Version | 0.25.0 |
| URL | https://python-zstandard.readthedocs.io/en/latest/, https://github.com/indygreg/python-zstandard |
| Revision | See the source archive digest in source.json |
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
npm run build:target -- vendor/python-zstandard@0.25.0
npm run review -- --target vendor/python-zstandard@0.25.0
```

Review evidence is bound to the tree digest. The human compliance verdict is pending independent review.

The 0.25.0 release source distribution shares 97 identical files with the [GitHub tag](https://github.com/indygreg/python-zstandard/tree/7a77a7510b8ce068e4a103d29aea1b5ec829d8b6). Its seven additional files are packaging metadata. Build the wheel from the recorded sdist.
