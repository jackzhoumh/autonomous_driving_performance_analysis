# apache-arrow 17.0.0

| Item | Recorded value |
| --- | --- |
| Name | apache-arrow |
| Version | 17.0.0 |
| URL | https://github.com/apache/arrow |
| Revision | 6a2e19a852b367c72d7b12da4d104456491ed8b7 |
| Update Mechanism | Explicit maintainer refresh and independent review |
| License | Apache-2.0 |
| License File | [LICENSE](LICENSE) |
| Shipped in offline HTML | yes |
| Security Critical | yes (shipped code, conservatively classified) |
| Source provenance | upstream |
| Local Modifications | See upstream snapshot and any patches/ directory |

The expanded files are in [src/](src/). Archive identity and exact submodule revisions, where available, are in [source.json](source.json). The build target, source tree SHA-256 and builder are in [build.json](build.json).

Run these commands from the project root.

```sh
npm run build:target -- vendor/apache-arrow@17.0.0
npm run review -- --target vendor/apache-arrow@17.0.0
```

Review evidence is bound to the tree digest. The human compliance verdict is pending independent review.

Source limitation: An independent package build from this revision has not been verified.
