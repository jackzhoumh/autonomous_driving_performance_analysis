# fastdom 1.0.12

| Item | Recorded value |
| --- | --- |
| Name | fastdom |
| Version | 1.0.12 |
| URL | git://github.com/wilsonpage/fastdom.git |
| Revision | 1.0.12 |
| Update Mechanism | Explicit maintainer refresh and independent review |
| License | MIT |
| License File | [LICENSE](LICENSE) |
| Shipped in offline HTML | yes |
| Security Critical | yes (shipped code, conservatively classified) |
| Source provenance | published-distribution |
| Local Modifications | See upstream snapshot and any patches/ directory |

The expanded files are in [src/](src/). Archive identity and exact submodule revisions, where available, are in [source.json](source.json). The build target, source tree SHA-256 and builder are in [build.json](build.json).

Run these commands from the project root.

```sh
npm run build:target -- vendor/fastdom@1.0.12
npm run review -- --target vendor/fastdom@1.0.12
```

Review evidence is bound to the tree digest. The human compliance verdict is pending independent review.

Source limitation: The publisher commit returned HTTP 404. The inspected upstream package manifest declared 1.0.11. The distribution includes readable JavaScript.
