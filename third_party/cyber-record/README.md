# cyber-record 0.1.13+local.20260929

| Item | Recorded value |
| --- | --- |
| Name | cyber-record |
| Version | 0.1.13+local.20260929 |
| URL | https://github.com/daohu527/cyber_record |
| Revision | Century local patch set of 2026-11-27, pinned by the source tree digest in [build.json](build.json) |
| Update Mechanism | Explicit maintainer refresh and independent review |
| License | Apache-2.0 |
| License File | [LICENSE](LICENSE) |
| Shipped in offline HTML | yes |
| Security Critical | yes (shipped code, conservatively classified) |
| Source provenance | project-pinned-source |
| Local Modifications | Project snapshot, pinned to the source digest |

The 2026-11-27 patch selects competing record descriptors using complete same-shard topic payloads and records its evidence in MCAP metadata. Its reference SOURCE-SHA256SUMS has SHA-256 `398c448d4b34152f0cac10c480c29980f1bcfed74b191f96b914087f44015a79`. The expanded files are in [src/](src/). Archive identity and exact submodule revisions, where available, are in [source.json](source.json). The build target, source tree SHA-256 and builder are in [build.json](build.json).

Run these commands from the project root.

```sh
npm run build:target -- vendor/cyber-record@0.1.13+local.20260929
npm run review -- --target vendor/cyber-record@0.1.13+local.20260929
```

Review evidence is bound to the tree digest. The human compliance verdict is pending independent review.
