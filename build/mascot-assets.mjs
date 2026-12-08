import fs from 'node:fs/promises';
import path from 'node:path';
import { projectDir as here } from './paths.ts';
import { BUILTIN_CHARACTER_SPECS } from '../components/mascot/types.ts';

const frameworkRoot = path.join(here, 'third_party/live2d-cubism-web-framework/src');
const frameworkSrc = path.join(frameworkRoot, 'src');
const shadersDir = path.join(frameworkRoot, 'Shaders/WebGL');
const coreFile = path.join(here, 'third_party/live2d-cubism-core/src/live2dcubismcore.min.js');
const samplesResourcesDir = path.join(here, 'third_party/live2d-cubism-web-samples/src/Samples/Resources');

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

/**
 * Loads all 8 official Live2D Cubism Web Samples (5-r.5) core model assets without altering artwork.
 * Omits .motion3.json and .wav files because built-in characters run strictly on their native
 * breath, eye-blink, physics, and pose parameters.
 */
export async function loadBuiltinMascotModels() {
  const catalog = [];
  const models = {};

  for (const spec of BUILTIN_CHARACTER_SPECS) {
    const dir = path.join(samplesResourcesDir, spec.folder);
    const entryFile = `${spec.folder}.model3.json`;
    const manifestPath = path.join(dir, entryFile);
    const manifestBytes = new Uint8Array(await fs.readFile(manifestPath));
    const manifest = JSON.parse(new TextDecoder().decode(manifestBytes));
    const refs = manifest.FileReferences ?? {};

    const files = [{ path: entryFile, bytes: manifestBytes }];
    const includeRef = async ref => {
      if (typeof ref !== 'string' || !ref.trim()) return false;
      const clean = ref.replaceAll('\\', '/').replace(/^\.\//, '');
      const full = path.join(dir, clean);
      const bytes = new Uint8Array(await fs.readFile(full));
      files.push({ path: clean, bytes });
      return true;
    };

    if (!await includeRef(refs.Moc)) throw new Error(`Missing built-in moc3 for ${spec.folder}`);
    const textures = Array.isArray(refs.Textures) ? refs.Textures : [];
    for (const tex of textures) {
      if (!await includeRef(tex)) throw new Error(`Missing built-in texture ${tex} for ${spec.folder}`);
    }
    const hasPhysics = await includeRef(refs.Physics);
    const hasPose = await includeRef(refs.Pose);
    await includeRef(refs.DisplayInfo);
    await includeRef(refs.UserData);

    const eyeBlinkParams = (manifest.Groups ?? [])
      .filter(g => g?.Name === 'EyeBlink' && Array.isArray(g.Ids))
      .flatMap(g => g.Ids);
    const hitAreas = (manifest.HitAreas ?? []).map(a => a?.Name).filter(Boolean);
    const totalBytes = files.reduce((sum, item) => sum + item.bytes.byteLength, 0);

    catalog.push({
      id: spec.id,
      name: spec.displayNameZh,
      origin: 'builtin',
      cubismVersion: spec.cubismVersion,
      entryFile,
      totalBytes,
      textureCount: textures.length,
      hasPhysics,
      hasPose,
      idleMotionGroups: [],
      allMotionGroups: [],
      motionCounts: {},
      expressions: [],
      eyeBlinkParams: eyeBlinkParams.length ? eyeBlinkParams : [...spec.defaultEyeBlinkParams],
      breathParams: [...spec.defaultBreathParams],
      hitAreas,
      warnings: [],
      importedAt: 0,
      licenseNote: spec.licenseNote,
    });
    models[spec.id] = { entryFile, files };
  }

  return { catalog, models };
}
