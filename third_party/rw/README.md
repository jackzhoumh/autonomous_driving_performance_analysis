# rw 1.3.3

| Item | Recorded value |
| --- | --- |
| Name | rw |
| Version | 1.3.3 |
| URL | https://github.com/mbostock/rw |
| Revision | 59819802cb6718a44aad42bb75ccb4f93f6efad5 |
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
npm run build:target -- vendor/rw@1.3.3
npm run review -- --target vendor/rw@1.3.3
```

Review evidence is bound to the tree digest. The human compliance verdict is pending independent review.

Source limitation: Independent rebuild from this revision awaits its upstream build dependencies.
