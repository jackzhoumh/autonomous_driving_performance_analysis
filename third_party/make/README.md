# make 4.4.1

| Item | Recorded value |
| --- | --- |
| Name | make |
| Version | 4.4.1 |
| URL | https://www.gnu.org/software/make/ |
| Revision | 4.4.1 |
| Update Mechanism | Explicit maintainer refresh and independent review |
| License | GPL-3.0-or-later |
| License File | [LICENSE](LICENSE) |
| Shipped in offline HTML | no |
| Security Critical | no (not shipped; supply chain reviewed separately) |
| Source provenance | upstream |
| Local Modifications | See upstream snapshot and any patches/ directory |

The expanded files are in [src/](src/). Archive identity and exact submodule revisions, where available, are in [source.json](source.json). The build target, source tree SHA-256 and builder are in [build.json](build.json).

Run these commands from the project root.

```sh
npm run build:target -- toolchain/make@4.4.1
npm run review -- --target toolchain/make@4.4.1
```

Review evidence is bound to the tree digest. The human compliance verdict is pending independent review.
