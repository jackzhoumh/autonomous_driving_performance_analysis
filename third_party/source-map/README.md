# source-map 0.6.1

| Item | Recorded value |
| --- | --- |
| Name | source-map |
| Version | 0.6.1 |
| URL | git+ssh://git@github.com/mozilla/source-map.git |
| Revision | ac518d2f21818146f3310557bd51c13d8cff2ba8 |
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
npm run build:target -- vendor/source-map@0.6.1
npm run review -- --target vendor/source-map@0.6.1
```

Review evidence is bound to the tree digest. The human compliance verdict is pending independent review.
