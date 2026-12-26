# acado 1.2.2beta

| Item | Recorded value |
| --- | --- |
| Name | acado |
| Version | 1.2.2beta |
| URL | https://github.com/acado/acado |
| Revision | b8e586639fc714bf3263152637da3b0efce23a32 |
| Update Mechanism | Explicit maintainer refresh and independent review |
| License | See upstream license files |
| License File | [LICENSE](LICENSE) |
| Shipped in offline HTML | no |
| Security Critical | no (not shipped; supply chain reviewed separately) |
| Source provenance | upstream |
| Local Modifications | Build applies [cmake-4.patch](patches/cmake-4.patch) |

The expanded files are in [src/](src/). Archive identity and exact submodule revisions, where available, are in [source.json](source.json). The build target, source tree SHA-256 and builder are in [build.json](build.json).

Run these commands from the project root.

```sh
npm run build:target -- vendor/acado@1.2.2beta
npm run review -- --target vendor/acado@1.2.2beta
```

Review evidence is bound to the tree digest. The human compliance verdict is pending independent review.
