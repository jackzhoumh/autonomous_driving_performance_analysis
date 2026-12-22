# command-line-usage 7.0.4

| Item | Recorded value |
| --- | --- |
| Name | command-line-usage |
| Version | 7.0.4 |
| URL | https://github.com/75lb/command-line-usage |
| Revision | f3dbb83dd7883b72a8bf84df9234bc8bb784d926 |
| Update Mechanism | Explicit maintainer refresh and independent review |
| License | MIT |
| License File | [LICENSE](LICENSE) |
| Shipped in offline HTML | no |
| Security Critical | no (not shipped; supply chain reviewed separately) |
| Source provenance | upstream |
| Local Modifications | See upstream snapshot and any patches/ directory |

The expanded files are in [src/](src/). Archive identity and exact submodule revisions, where available, are in [source.json](source.json). The build target, source tree SHA-256 and builder are in [build.json](build.json).

Run these commands from the project root.

```sh
npm run build:target -- vendor/command-line-usage@7.0.4
npm run review -- --target vendor/command-line-usage@7.0.4
```

Review evidence is bound to the tree digest. The human compliance verdict is pending independent review.

Source limitation: Independent rebuild from this revision awaits its upstream build dependencies.
