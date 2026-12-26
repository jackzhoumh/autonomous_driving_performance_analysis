# javascript-obfuscator 5.12.3

| Item | Recorded value |
| --- | --- |
| Name | javascript-obfuscator |
| Version | 5.12.3 |
| URL | https://github.com/javascript-obfuscator/javascript-obfuscator |
| Revision | 2dbea650cd9885cfa4b7ed044b0e7958e1ef8dc9 |
| Update Mechanism | Explicit maintainer refresh and independent review |
| License | BSD-2-Clause |
| License File | [LICENSE](LICENSE) |
| Shipped in offline HTML | no |
| Security Critical | no (not shipped; supply chain reviewed separately) |
| Source provenance | upstream |
| Local Modifications | See upstream snapshot and any patches/ directory |

The expanded files are in [src/](src/). Archive identity and exact submodule revisions, where available, are in [source.json](source.json). The build target, source tree SHA-256 and builder are in [build.json](build.json).

Run these commands from the project root.

```sh
npm run build:target -- vendor/javascript-obfuscator@5.12.3
npm run review -- --target vendor/javascript-obfuscator@5.12.3
```

Review evidence is bound to the tree digest. The human compliance verdict is pending independent review.

Source limitation: The Node and CLI distribution entries use Inversify 8 synchronous APIs. Regenerate the local tarball with tools/vendor/repack-compat.py from the verified publisher tarball.
