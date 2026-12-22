# hastscript 9.0.3

| Item | Recorded value |
| --- | --- |
| Name | hastscript |
| Version | 9.0.3 |
| URL | https://github.com/syntax-tree/hastscript |
| Revision | 777ba266a2750538a2254a0f5a9a0086f2c64252 |
| Update Mechanism | Explicit maintainer refresh and independent review |
| License | MIT |
| License File | [LICENSE](LICENSE) |
| Shipped in offline HTML | yes |
| Security Critical | yes (shipped code, conservatively classified) |
| Source provenance | upstream |
| Local Modifications | See upstream snapshot and any patches/ directory |

The expanded files are in [src/](src/). Archive identity and exact submodule revisions, where available, are in [source.json](source.json). The build target, source tree SHA-256 and builder are in [build.json](build.json).

Run these commands from the project root.

```sh
npm run build:target -- vendor/hastscript@9.0.3
npm run review -- --target vendor/hastscript@9.0.3
```

Review evidence is bound to the tree digest. The human compliance verdict is pending independent review.

Source limitation: An independent package build from this revision has not been verified.

The npm publisher identifies this exact commit; the source package manifest declares 9.0.2.
