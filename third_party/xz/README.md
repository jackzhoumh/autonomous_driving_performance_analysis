# xz 5.8.5

| Item | Recorded value |
| --- | --- |
| Name | xz |
| Version | 5.8.5 |
| URL | https://tukaani.org/xz/ |
| Revision | v5.8.5 |
| Update Mechanism | Explicit maintainer refresh and independent review |
| License | See upstream license files |
| License File | [LICENSE](LICENSE) |
| Shipped in offline HTML | no |
| Security Critical | no (not shipped; supply chain reviewed separately) |
| Source provenance | upstream |
| Local Modifications | See upstream snapshot and any patches/ directory |

The expanded files are in [src/](src/). Archive identity and exact submodule revisions, where available, are in [source.json](source.json). The build target, source tree SHA-256 and builder are in [build.json](build.json).

Run these commands from the project root.

```sh
npm run build:target -- vendor/xz@5.8.5
npm run review -- --target vendor/xz@5.8.5
```

Review evidence is bound to the tree digest. The human compliance verdict is pending independent review.
