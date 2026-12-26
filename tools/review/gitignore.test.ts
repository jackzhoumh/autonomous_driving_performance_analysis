import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {copyFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));

interface ModuleIgnoreCase {
  readonly gitignore: string;
  readonly ignoredSample: string;
}

const MODULE_CASES: readonly ModuleIgnoreCase[] = [
  {gitignore: 'components/analysis/obstacles/.gitignore', ignoredSample: 'components/analysis/obstacles/run.obstacles.json'},
  {gitignore: 'analyzer/webui/pages/obstacles/.gitignore', ignoredSample: 'analyzer/webui/pages/obstacles/figure.obstacles.png'},
  {gitignore: '.gitignore', ignoredSample: '.vscode/settings.json'},
  {gitignore: 'components/contracts/.gitignore', ignoredSample: 'components/contracts/schema.tmp.ts'},
  {gitignore: 'components/recording/.gitignore', ignoredSample: 'components/recording/sample.mcap'},
  {gitignore: 'components/conversion/.gitignore', ignoredSample: 'components/conversion/merged.zip'},
  {gitignore: 'components/logging/.gitignore', ignoredSample: 'components/logging/session.jsonl'},
  {gitignore: 'components/mascot/.gitignore', ignoredSample: 'components/mascot/session.mascot-debug.json'},
  {gitignore: 'components/security/.gitignore', ignoredSample: 'components/security/debug.key'},
  {
    gitignore: 'components/analysis/trajectory/.gitignore',
    ignoredSample: 'components/analysis/trajectory/run.trajectory.csv',
  },
  {
    gitignore: 'components/analysis/heading/.gitignore',
    ignoredSample: 'components/analysis/heading/run.heading.csv',
  },
  {
    gitignore: 'components/analysis/speed/.gitignore',
    ignoredSample: 'components/analysis/speed/run.speed.csv',
  },
  {
    gitignore: 'components/analysis/faults/.gitignore',
    ignoredSample: 'components/analysis/faults/cycle.faults.json',
  },
  {
    gitignore: 'components/analysis/statistics/.gitignore',
    ignoredSample: 'components/analysis/statistics/window.psd.json',
  },
  {
    gitignore: 'components/analysis/runtime_state/.gitignore',
    ignoredSample: 'components/analysis/runtime_state/debug.custom.mmd',
  },
  {
    gitignore: 'components/analysis/timing/.gitignore',
    ignoredSample: 'components/analysis/timing/window.timing.json',
  },
  {
    gitignore: 'components/analysis/cilqr/.gitignore',
    ignoredSample: 'components/analysis/cilqr/frame.cilqr.json',
  },
  {
    gitignore: 'components/analysis/mpc/.gitignore',
    ignoredSample: 'components/analysis/mpc/c_generated_code_4ws/acados_solver.c',
  },
  {gitignore: 'analyzer/app/.gitignore', ignoredSample: 'analyzer/app/main.bundle.js'},
  {gitignore: 'analyzer/common/.gitignore', ignoredSample: 'analyzer/common/local.profile-export.json'},
  {gitignore: 'analyzer/session/.gitignore', ignoredSample: 'analyzer/session/trace.cycle-dump.json'},
  {gitignore: 'analyzer/workers/.gitignore', ignoredSample: 'analyzer/workers/analysis.worker.bundle.js'},
  {gitignore: 'analyzer/test/.gitignore', ignoredSample: 'analyzer/test/browser/failure.png'},
  {
    gitignore: 'analyzer/webui/conversion/.gitignore',
    ignoredSample: 'analyzer/webui/conversion/conversion-results.zip',
  },
  {gitignore: 'analyzer/webui/logging/.gitignore', ignoredSample: 'analyzer/webui/logging/export.log'},
  {gitignore: 'analyzer/webui/mascot/.gitignore', ignoredSample: 'analyzer/webui/mascot/stage.mascot-preview.png'},
  {gitignore: 'analyzer/webui/resources/.gitignore', ignoredSample: 'analyzer/webui/resources/style.min.css'},
  {gitignore: 'analyzer/webui/settings/.gitignore', ignoredSample: 'analyzer/webui/settings/local.draft.json'},
  {
    gitignore: 'analyzer/webui/timeline/.gitignore',
    ignoredSample: 'analyzer/webui/timeline/debug.aeb-segments.json',
  },
  {
    gitignore: 'analyzer/webui/pages/trajectory_preview/.gitignore',
    ignoredSample: 'analyzer/webui/pages/trajectory_preview/shot.preview.svg',
  },
  {
    gitignore: 'analyzer/webui/pages/trajectory_sequence/.gitignore',
    ignoredSample: 'analyzer/webui/pages/trajectory_sequence/shot.sequence.svg',
  },
  {
    gitignore: 'analyzer/webui/pages/heading/.gitignore',
    ignoredSample: 'analyzer/webui/pages/heading/shot.heading.svg',
  },
  {
    gitignore: 'analyzer/webui/pages/speed/.gitignore',
    ignoredSample: 'analyzer/webui/pages/speed/shot.speed.svg',
  },
  {
    gitignore: 'analyzer/webui/pages/control_errors/.gitignore',
    ignoredSample: 'analyzer/webui/pages/control_errors/plot.control-errors.svg',
  },
  {
    gitignore: 'analyzer/webui/pages/faults/.gitignore',
    ignoredSample: 'analyzer/webui/pages/faults/export.faults.csv',
  },
  {
    gitignore: 'analyzer/webui/pages/statistics/.gitignore',
    ignoredSample: 'analyzer/webui/pages/statistics/export.spectrum.svg',
  },
  {
    gitignore: 'analyzer/webui/pages/runtime_state/.gitignore',
    ignoredSample: 'analyzer/webui/pages/runtime_state/export.uml.svg',
  },
  {
    gitignore: 'analyzer/webui/pages/timing/.gitignore',
    ignoredSample: 'analyzer/webui/pages/timing/export.timing.svg',
  },
  {
    gitignore: 'analyzer/webui/pages/cilqr/.gitignore',
    ignoredSample: 'analyzer/webui/pages/cilqr/export.cost-table.csv',
  },
  {
    gitignore: 'analyzer/webui/pages/mpc/.gitignore',
    ignoredSample: 'analyzer/webui/pages/mpc/export.mpc.svg',
  },
  {gitignore: 'base/.gitignore', ignoredSample: 'base/check.i18n-diff.json'},
  {gitignore: 'ui/.gitignore', ignoredSample: 'ui/sample.chart-debug.svg'},
  {gitignore: 'build/.gitignore', ignoredSample: 'build/main.metafile.json'},
  {gitignore: 'buildtools/.gitignore', ignoredSample: 'buildtools/seeds/linux-x64/go/bin/go'},
  {gitignore: 'tools/catalog/.gitignore', ignoredSample: 'tools/catalog/next.catalog.tmp.json'},
  {gitignore: 'tools/vendor/.gitignore', ignoredSample: 'tools/vendor/pkg.tgz.original'},
  {gitignore: 'tools/review/.gitignore', ignoredSample: 'tools/review/scan.cppcheck.xml'},
  {gitignore: 'testing/.gitignore', ignoredSample: 'testing/coverage/lcov.info'},
  {gitignore: 'testing/docker/.gitignore', ignoredSample: 'testing/docker/server-eval.iso'},
  {gitignore: 'config/.gitignore', ignoredSample: 'config/.env.local'},
  {gitignore: 'config/.gitignore', ignoredSample: 'config/auth-credentials.json'},
  {gitignore: 'docs/.gitignore', ignoredSample: 'docs/review/iso-standard.pdf'},
  {gitignore: 'third_party/.gitignore', ignoredSample: 'third_party/archive.tgz.original'},
];

const AUTHORED_TREES = [
  'analyzer',
  'base',
  'build',
  'buildtools',
  'components',
  'config',
  'docs',
  'testing',
  'tools',
  'ui',
] as const;

async function collectFiles(relativeDir: string): Promise<string[]> {
  const entries = await readdir(path.join(ROOT, relativeDir), {withFileTypes: true});
  const results: string[] = [];
  for (const entry of entries) {
    if (entry.name === '__pycache__') continue;
    const child = path.posix.join(relativeDir, entry.name);
    if (entry.isDirectory() && child !== 'buildtools/seeds') {
      results.push(...(await collectFiles(child)));
    } else if (entry.isFile() || entry.isSymbolicLink()) {
      results.push(child);
    }
  }
  return results;
}

test('feature gitignore files govern local artifacts without ignoring archived sources', async () => {
  const expectedGitignores = [...new Set(MODULE_CASES.map((item) => item.gitignore))].sort();
  assert.equal(expectedGitignores.length, 52);

  for (const file of expectedGitignores) {
    const text = await readFile(path.join(ROOT, file), 'utf8');
    assert.ok(!text.includes('\r'), `Expected LF line endings in ${file}`);
    assert.ok(text.endsWith('\n'), `Expected trailing newline in ${file}`);
    const rules = text
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith('#'));
    assert.ok(rules.length > 0, `Expected active ignore patterns in ${file}`);
  }

  const allControlledFiles: string[] = [
    '.gitattributes',
    '.gitignore',
    '.env.example',
    '.npmrc',
    'AGENTS.md',
    'README.md',
    'VALIDATION.md',
    'agent.md',
    'docs/AGENTS.md',
    'docs/VALIDATION.md',
    'index.html',
    'package-lock.json',
    'package.json',
    'tsconfig.json',
    'third_party/.gitignore',
    'third_party/README.md',
    'third_party/catalog.json',
    'third_party/manifest.json',
    'third_party/model-python.json',
    'third_party/requirements-darwin-arm64.lock',
    'third_party/requirements-win32-x64.lock',
    'third_party/requirements.lock',
    'third_party/shipped-npm.json',
  ];
  const prebuilt = Object.keys(JSON.parse(await readFile(path.join(ROOT, 'buildtools/prebuilt-inputs.json'), 'utf8')));
  const generatedInputs = new Set(prebuilt);
  for (const dir of AUTHORED_TREES) {
    allControlledFiles.push(...(await collectFiles(dir)).filter(file => !generatedInputs.has(file)));
  }
  allControlledFiles.push(...(await collectFiles('third_party/notices')));

  const discoveredGitignores = allControlledFiles.filter(
    (item) => item === '.gitignore' || item.endsWith('/.gitignore'),
  );
  assert.deepEqual([...new Set(discoveredGitignores)].sort(), expectedGitignores);

  const manifest = JSON.parse(await readFile(path.join(ROOT, 'third_party/manifest.json'), 'utf8')) as {
    npm: Array<{file: string; sourceDirectory: string}>;
    python: {wheels: Array<{file: string}>};
  };
  const sampleNpm = manifest.npm[0];
  const sampleWheel = manifest.python.wheels[0];
  allControlledFiles.push(
    path.posix.join('third_party', path.posix.dirname(sampleNpm.sourceDirectory), 'source.json'),
    path.posix.join('third_party', path.posix.dirname(sampleNpm.sourceDirectory), 'build.json'),
    path.posix.join('third_party', path.posix.dirname(sampleNpm.sourceDirectory), 'README.md'),
  );
  const catalog = JSON.parse(await readFile(path.join(ROOT, 'third_party/catalog.json'), 'utf8')) as {
    libraries: Array<{path: string; provenance: string; purpose?: string}>;
  };
  const platformArchives = [];
  const downloadArchives = [];
  for (const library of catalog.libraries.filter(entry => entry.provenance !== 'published-distribution')) {
    const descriptor = JSON.parse(await readFile(path.join(ROOT, 'third_party', library.path, 'source.json'), 'utf8')) as {
      localArchive: string;
      downloadOnly?: boolean;
      submoduleSources?: Record<string, {localArchive: string; downloadOnly?: boolean}>;
      validationSdks?: Record<string, {archive: string; cache?: string}>;
    };
    const platformOnly = library.purpose === 'platform-verification';
    for (const {localArchive, downloadOnly} of [descriptor, ...Object.values(descriptor.submoduleSources ?? {})]) {
      assert.equal(path.posix.dirname(localArchive), library.path);
      const archive = path.posix.join('third_party', localArchive);
      if (downloadOnly || library.path === 'live2d-cubism-web-samples') downloadArchives.push(archive);
      else (platformOnly ? platformArchives : allControlledFiles).push(archive);
    }
    if (platformOnly) {
      const version = path.posix.join('third_party', library.path);
      for (const file of ['source.json', 'build.json', 'LICENSE', 'README.md']) {
        allControlledFiles.push(path.posix.join(version, file));
      }
      for (const {archive, cache} of Object.values(descriptor.validationSdks ?? {})) {
        platformArchives.push(cache ?? path.posix.join(version, archive));
      }
    }
  }

  const sandbox = await mkdtemp(path.join(os.tmpdir(), 'adpa-gitignore-check-'));
  const repoDir = path.join(sandbox, 'repo');
  const globalIgnore = path.join(sandbox, 'global-ignore');
  const gitEnv = {
    ...process.env,
    GIT_CONFIG_NOSYSTEM: '1',
    HOME: sandbox,
    XDG_CONFIG_HOME: sandbox,
  };
  try {
    await mkdir(repoDir, {recursive: true});
    // Exercise project exceptions for document names ignored by a developer's global rules.
    await writeFile(globalIgnore, 'AGENTS.md\nVALIDATION.md\n', 'utf8');

    const init = spawnSync('git', ['init', '-q'], {cwd: repoDir, env: gitEnv, encoding: 'utf8'});
    assert.equal(init.status, 0, init.stderr);
    const cfg = spawnSync('git', ['config', 'core.excludesFile', globalIgnore], {
      cwd: repoDir,
      env: gitEnv,
      encoding: 'utf8',
    });
    assert.equal(cfg.status, 0, cfg.stderr);

    for (const rel of expectedGitignores) {
      const target = path.join(repoDir, rel);
      await mkdir(path.dirname(target), {recursive: true});
      await copyFile(path.join(ROOT, rel), target);
    }

    const controlledCheck = spawnSync('git', ['check-ignore', '--no-index', '--stdin'], {
      cwd: repoDir,
      env: gitEnv,
      input: allControlledFiles.join('\n') + '\n',
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
    });
    assert.equal(
      controlledCheck.stdout.trim(),
      '',
      `Tracked or archived files were unexpectedly ignored:\n${controlledCheck.stdout}`,
    );
    assert.equal(controlledCheck.status, 1, controlledCheck.stderr);

    const rootGlobals = [
      'node_modules/antd/package.json',
      '.npm-cache/_cacache/index-v5/cache-entry',
      '.venv/bin/python',
      '.env',
      '.env.local',
      'out/auth-credentials.json',
      'out/linux-x64/release/full/status.json',
      'out/platform-verification/runs/matrix-example/wasm-validation.json',
      'dist/index.html',
      'artifacts/cycle-23278.json',
      'output/playwright/workbench.png',
      'tsconfig.tsbuildinfo',
      '__pycache__/tool.cpython-312.pyc',
    ];
    for (const item of rootGlobals) {
      const res = spawnSync('git', ['check-ignore', '-v', '--no-index', item], {
        cwd: repoDir,
        env: gitEnv,
        encoding: 'utf8',
      });
      assert.equal(res.status, 0, `Expected root ignore for ${item}`);
      assert.match(res.stdout, /^\.gitignore:\d+:[^!]/, `Expected a root exclusion for ${item}`);
    }

    const cachedInputs = [
      path.posix.join('third_party', sampleNpm.file),
      path.posix.join('third_party', sampleWheel.file),
      'third_party/glog/src/src/logging.cc',
      'buildtools/seeds/linux-x64/go1.27.5.linux-amd64.tar.gz',
      'buildtools/seeds/win32-x64/node-v26.15.1-win-x64.zip',
      'third_party/live2d-cubism-core/distfiles/live2dcubismcore.min.js',
      'third_party/live2d-cubism-core/live2dcubismcore.d.ts',
      'third_party/live2d-cubism-web-samples/Samples/Resources/Model.moc3',
      ...platformArchives,
      ...downloadArchives,
      ...prebuilt,
    ];
    for (const item of cachedInputs) {
      const res = spawnSync('git', ['check-ignore', '--no-index', item], {cwd: repoDir, env: gitEnv});
      assert.equal(res.status, 0, `Expected dependency cache to be ignored: ${item}`);
    }
    for (const {gitignore, ignoredSample} of MODULE_CASES) {
      const res = spawnSync('git', ['check-ignore', '-v', '--no-index', ignoredSample], {
        cwd: repoDir,
        env: gitEnv,
        encoding: 'utf8',
      });
      assert.equal(res.status, 0, `Expected ${ignoredSample} to be ignored by ${gitignore}`);
      assert.ok(
        res.stdout.startsWith(`${gitignore}:`),
        `Expected ${gitignore} to own ignore rule for ${ignoredSample}, got: ${res.stdout.trim()}`,
      );
    }
  } finally {
    await rm(sandbox, {recursive: true, force: true});
  }
});
