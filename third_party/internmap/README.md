# internmap 2.0.3

| Item | Recorded value |
| --- | --- |
| Name | internmap |
| Version | 2.0.3 |
| URL | https://github.com/mbostock/internmap |
| Revision | 78db0b387b951c036f7a8d6580d98afd8f416a5e |
| Update Mechanism | Explicit maintainer refresh and independent review |
| License | ISC |
| License File | [LICENSE](LICENSE) |
| Shipped in offline HTML | no |
| Security Critical | no (not shipped; supply chain reviewed separately) |
| Source provenance | upstream |
| Local Modifications | See upstream snapshot and any patches/ directory |

The expanded files are in [src/](src/). Archive identity and exact submodule revisions, where available, are in [source.json](source.json). The build target, source tree SHA-256 and builder are in [build.json](build.json).

Run these commands from the project root.

```sh
npm run build:target -- vendor/internmap@2.0.3
npm run review -- --target vendor/internmap@2.0.3
```

Review evidence is bound to the tree digest. The human compliance verdict is pending independent review.

Source limitation: Independent rebuild from this revision awaits its upstream build dependencies.
