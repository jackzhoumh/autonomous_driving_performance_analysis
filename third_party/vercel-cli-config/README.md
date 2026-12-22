# @vercel/cli-config 0.3.1

| Item | Recorded value |
| --- | --- |
| Name | @vercel/cli-config |
| Version | 0.3.1 |
| URL | https://github.com/vercel/vercel |
| Revision | 84878e532142f0ac584953695658b324eb9e5b80 |
| Update Mechanism | Explicit maintainer refresh and independent review |
| License | Apache-2.0 |
| License File | [LICENSE](LICENSE) |
| Shipped in offline HTML | no |
| Security Critical | no (not shipped; supply chain reviewed separately) |
| Source provenance | project-pinned-source |
| Local Modifications | Build applies [release-0.3.1.patch](patches/release-0.3.1.patch) |

The expanded files are in [src/](src/). Archive identity and exact submodule revisions, where available, are in [source.json](source.json). The build target, source tree SHA-256 and builder are in [build.json](build.json).

Run these commands from the project root.

```sh
npm run build:target -- vendor/vercel-cli-config@0.3.1
npm run review -- --target vendor/vercel-cli-config@0.3.1
```

Review evidence is bound to the tree digest. The human compliance verdict is pending independent review.

The original publisher commit is unknown. The recorded GitHub revision is the reproducible source base. The build applies [the 0.3.1 backport](patches/release-0.3.1.patch) to the archived 0.3.4 tree. It removes two later configuration fields and restores the two published declaration comments. All 14 emitted files must match the locked release. [GitHub package source](https://github.com/vercel/vercel/tree/84878e532142f0ac584953695658b324eb9e5b80/packages/cli-config)
