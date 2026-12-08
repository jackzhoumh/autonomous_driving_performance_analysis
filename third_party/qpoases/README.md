# qpOASES century-snapshot

| Item | Recorded value |
| --- | --- |
| Name | qpOASES |
| Version | century-snapshot |
| URL | https://github.com/coin-or/qpOASES |
| Revision | See the source archive digest in source.json |
| Update Mechanism | Explicit maintainer refresh and independent review |
| License | See upstream license files |
| License File | [LICENSE](LICENSE) |
| Shipped in offline HTML | yes |
| Security Critical | yes (shipped code, conservatively classified) |
| Source provenance | project-pinned-source |
| Local Modifications | Project snapshot, pinned to the source digest |

The expanded files are in [src/](src/). Archive identity and exact submodule revisions, where available, are in [source.json](source.json). The build target, source tree SHA-256 and builder are in [build.json](build.json).

Run these commands from the project root.

```sh
npm run build:target -- vendor/qpoases@century-snapshot
npm run review -- --target vendor/qpoases@century-snapshot
```

Review evidence is bound to the tree digest. The human compliance verdict is pending independent review.
