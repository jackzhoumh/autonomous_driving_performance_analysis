# refractor 5.0.0

| Item | Recorded value |
| --- | --- |
| Name | refractor |
| Version | 5.0.0 |
| URL | https://github.com/wooorm/refractor |
| Revision | ed824ac801ef4bb5b25f73a4bcd6ce46b7eec8c9 |
| Update Mechanism | Explicit maintainer refresh and independent review |
| License | MIT |
| License File | [LICENSE](LICENSE) |
| Shipped in offline HTML | yes |
| Security Critical | yes (shipped code, conservatively classified) |
| Source provenance | upstream |
| Local Modifications | See upstream snapshot and any patches/ directory |

The expanded files are in [src/](src/). Archive identity and exact submodule revisions, where available, are in [source.json](source.json). The build target, source tree SHA-256 and builder are in [build.json](build.json).

Run these commands from the project root.

```sh
npm run build:target -- vendor/refractor@5.0.0
npm run review -- --target vendor/refractor@5.0.0
```

Review evidence is bound to the tree digest. The human compliance verdict is pending independent review.

Source limitation: An independent package build from this revision has not been verified.
