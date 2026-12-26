# zlib 1.4

| Item | Recorded value |
| --- | --- |
| Name | zlib |
| Version | 1.4 |
| URL | https://github.com/madler/zlib |
| Revision | 99623ef7097352da7993ba614161fd6a311e046e |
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
npm run build:target -- vendor/zlib@1.4
npm run review -- --target vendor/zlib@1.4
```

Review evidence is bound to the tree digest. The human compliance verdict is pending independent review.
