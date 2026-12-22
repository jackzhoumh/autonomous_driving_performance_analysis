# tera-renderer 0.2.1

| Item | Recorded value |
| --- | --- |
| Name | tera-renderer |
| Version | 0.2.1 |
| URL | https://github.com/acados/tera_renderer |
| Revision | v0.2.1 |
| Update Mechanism | Explicit maintainer refresh and independent review |
| License | Not declared in the upstream v0.2.1 source archive |
| License File | None in this tag. Source and executable files must stay outside published artifacts. |
| Shipped in offline HTML | no |
| Security Critical | no (not shipped; supply chain reviewed separately) |
| Source provenance | upstream |
| Local Modifications | See upstream snapshot and any patches/ directory |

Only the registry and documentation are distributed. Local expansion uses the pinned source from upstream. Archive identity and exact submodule revisions, where available, are in [source.json](source.json). The build target, source tree SHA-256 and builder are in [build.json](build.json).

Run these commands from the project root.

```sh
npm run build:target -- vendor/tera-renderer@0.2.1
npm run review -- --target vendor/tera-renderer@0.2.1
```

Review evidence is bound to the tree digest. The human compliance verdict is pending independent review.

The generator is needed only for rebuilding solver models. A normal web build uses the prepared solver artifacts.
