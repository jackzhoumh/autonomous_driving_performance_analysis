import fs from 'node:fs/promises';
import path from 'node:path';
import { projectDir as here } from './paths.ts';
import {createHash} from 'node:crypto';

const frameworkRoot = path.join(here, 'third_party/live2d-cubism-web-framework/src');
const frameworkSrc = path.join(frameworkRoot, 'src');
const shadersDir = path.join(frameworkRoot, 'Shaders/WebGL');
const coreFile = path.resolve(process.env.LIVE2D_CORE_DIR ||
  path.join(here, 'third_party/live2d-cubism-core/src'), 'live2dcubismcore.min.js');

/**
 * Esbuild plugin exposing the official Live2D Cubism Web Framework (5-r.5) and
 * Live2D Cubism Core (06.00.0001) as 'live2d-cubism-runtime', with all official WebGL
 * GLSL shaders inlined so zero runtime network requests occur.
 */
export function live2dCubismPlugin() {
  return {
    name: 'live2d-cubism-runtime',
    setup(plugin) {
      plugin.onResolve({ filter: /^live2d-cubism-core-boot$/ }, () => ({
        path: 'live2d-cubism-core-boot',
        namespace: 'live2d-cubism',
      }));
      plugin.onLoad({ filter: /^live2d-cubism-core-boot$/, namespace: 'live2d-cubism' }, async () => {
        const coreSource = await fs.readFile(coreFile, 'utf8');
        const pin = JSON.parse(await fs.readFile(path.join(here, 'third_party/live2d-cubism-core/source.json'), 'utf8'));
        if (createHash('sha256').update(coreSource).digest('hex') !== pin.archiveSha256)
          throw Error('Unexpected local Cubism Core. Check docs/features/mascot.md.');
        const contents = `
// Official Live2D Cubism Core 06.00.0001 (Redistributable Code)
if (!globalThis.Live2DCubismCore) {
  (function() {
    var Live2DCubismCore = {};
    var exports = undefined, module = undefined, define = undefined;
    ${coreSource}
    globalThis.Live2DCubismCore = Live2DCubismCore;
  })();
}
export async function ensureCubismCoreReady() {
  for (let i = 0; i < 400; i++) {
    try {
      if (globalThis.Live2DCubismCore?.Version?.csmGetVersion?.()) return;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error('Live2D Cubism Core WASM failed to initialize');
}
`;
        return { contents, loader: 'js', resolveDir: frameworkSrc };
      });
      plugin.onResolve({ filter: /^live2d-cubism-runtime$/ }, () => ({
        path: 'live2d-cubism-runtime',
        namespace: 'live2d-cubism',
      }));
      plugin.onLoad({ filter: /^live2d-cubism-runtime$/, namespace: 'live2d-cubism' }, async () => {
        const shaderFiles = (await fs.readdir(shadersDir))
          .filter(name => name.endsWith('.vert') || name.endsWith('.frag'))
          .sort();
        const shaderMap = {};
        for (const name of shaderFiles) {
          shaderMap[name.toLowerCase()] = await fs.readFile(path.join(shadersDir, name), 'utf8');
        }
        const fw = p => JSON.stringify(path.join(frameworkSrc, p));
        const contents = `
import 'live2d-cubism-core-boot';
export { ensureCubismCoreReady } from 'live2d-cubism-core-boot';

import { CubismShader_WebGL, CubismShaderManager_WebGL } from ${fw('rendering/cubismshader_webgl.ts')};
const __inlineShaders = ${JSON.stringify(shaderMap)};
CubismShader_WebGL.prototype.loadShader = async function(url) {
  const filename = String(url ?? '').split('/').pop().toLowerCase();
  const src = __inlineShaders[filename];
  if (typeof src !== 'string') throw new Error('Missing inlined Cubism shader: ' + filename);
  return src;
};

export { CubismShader_WebGL, CubismShaderManager_WebGL };
export { CubismFramework } from ${fw('live2dcubismframework.ts')};
export { CubismModelSettingJson } from ${fw('cubismmodelsettingjson.ts')};
export { CubismUserModel } from ${fw('model/cubismusermodel.ts')};
export { CubismModel } from ${fw('model/cubismmodel.ts')};
export { CubismMoc } from ${fw('model/cubismmoc.ts')};
export { CubismMatrix44 } from ${fw('math/cubismmatrix44.ts')};
export { CubismModelMatrix } from ${fw('math/cubismmodelmatrix.ts')};
export { CubismTargetPoint } from ${fw('math/cubismtargetpoint.ts')};
export { CubismBreath, BreathParameterData } from ${fw('effect/cubismbreath.ts')};
export { CubismEyeBlink } from ${fw('effect/cubismeyeblink.ts')};
export { CubismLook, LookParameterData } from ${fw('effect/cubismlook.ts')};
export { CubismMotion } from ${fw('motion/cubismmotion.ts')};
export { ACubismMotion } from ${fw('motion/acubismmotion.ts')};
`;
        return { contents, loader: 'js', resolveDir: frameworkSrc };
      });
    },
  };
}
