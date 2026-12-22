# live2d-cubism-web-framework 5-r.5

| Item | Recorded value |
| --- | --- |
| Name | Live2D Cubism Web Framework |
| Version | 5-r.5 |
| URL | https://github.com/Live2D/CubismWebFramework |
| Revision | 5-r.5 |
| Update Mechanism | Explicit maintainer refresh and independent review |
| License | Live2D Open Software License |
| License File | [LICENSE](LICENSE) |
| Shipped in offline HTML | No public redistribution. Local builds use a separately supplied SDK without sample characters. |
| Security Critical | yes (shipped code, conservatively classified) |
| Source provenance | upstream |
| Local Modifications | None; shaders are inlined at bundle time by build/release-assets.mjs |

The local builder uses a SHA-256-pinned source archive from the official
[Live2D repository](https://github.com/Live2D/CubismWebFramework/tree/5-r.5).
The archive is cached locally and excluded from Git and exported bundles.
For offline installation, point `LIVE2D_FRAMEWORK_ARCHIVE` at the original tarball.
The [Live2D Open Software License](https://www.live2d.com/eula/live2d-open-software-license-agreement_en.html)
applies separately. Keep the upstream notices and check all redistribution
conditions. See the [local build instructions](../../docs/features/mascot.md).
