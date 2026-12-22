# d3 7.9.2

| Item | Recorded value |
| --- | --- |
| Name | d3 |
| Version | 7.9.2 |
| URL | https://github.com/d3/d3 |
| Revision | db118c93a429e82b83f091dbaa18fd0a82c06130 |
| Update Mechanism | Explicit maintainer refresh and independent review |
| License | ISC |
| License File | [LICENSE](LICENSE) |
| Shipped in offline HTML | yes |
| Security Critical | yes (shipped code, conservatively classified) |
| Source provenance | upstream |
| Local Modifications | See upstream snapshot and any patches/ directory |

The expanded files are in [src/](src/). Archive identity and exact submodule revisions, where available, are in [source.json](source.json). The build target, source tree SHA-256 and builder are in [build.json](build.json).

Run these commands from the project root.

```sh
npm run build:target -- vendor/d3@7.9.2
npm run review -- --target vendor/d3@7.9.2
```

Review evidence is bound to the tree digest. The human compliance verdict is pending independent review.

Source limitation: An independent package build from this revision has not been verified.
