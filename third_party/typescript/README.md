# typescript 7.0.2

| Item | Recorded value |
| --- | --- |
| Name | typescript |
| Version | 7.0.2 |
| URL | https://codeload.github.com/microsoft/typescript-go/tar.gz/2bd066d87f5bafd315be9f40889d0a60b9e58e0b |
| Revision | 2bd066d87f5bafd315be9f40889d0a60b9e58e0b |
| Update Mechanism | Explicit maintainer refresh and independent review |
| License | Apache-2.0 |
| License File | [LICENSE](LICENSE) |
| Shipped in offline HTML | no |
| Security Critical | no (not shipped; supply chain reviewed separately) |
| Source provenance | upstream |
| Local Modifications | See upstream snapshot and any patches/ directory |

The expanded files are in [src/](src/). Archive identity and exact submodule revisions, where available, are in [source.json](source.json). The build target, source tree SHA-256 and builder are in [build.json](build.json).

The source recipe also records the additions to `go.sum` for the locked offline module graph. Source restoration applies these entries before checking the reference tree SHA-256.

Run these commands from the project root.

```sh
npm run build:target -- vendor/typescript@7.0.2
npm run review -- --target vendor/typescript@7.0.2
```

Review evidence is bound to the tree digest. The human compliance verdict is pending independent review.
