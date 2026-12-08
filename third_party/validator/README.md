# validator 13.15.35

| Item | Recorded value |
| --- | --- |
| Name | validator |
| Version | 13.15.35 |
| URL | git+https://github.com/validatorjs/validator.js.git |
| Revision | 7a8079709cd4cb27b2a1846e6f6508d68c9d928f |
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
npm run build:target -- vendor/validator@13.15.35
npm run review -- --target vendor/validator@13.15.35
```

Review evidence is bound to the tree digest. The human compliance verdict is pending independent review.
