// 单文件 EXE 打包脚本：收集精简运行时与 @electron/asar 依赖，调用 Node 26 原生 --build-sea 输出 outputs/Antigravity-Mods.exe
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUTPUT_DIR = path.join(ROOT_DIR, 'outputs');
const OUTPUT_EXE = path.join(OUTPUT_DIR, 'Antigravity-Mods.exe');
const TEMP_BASE = fs.existsSync('D:\\Data\\.temp') ? 'D:\\Data\\.temp' : os.tmpdir();
const BUILD_TMP = path.join(TEMP_BASE, 'agy-sea-build');

const EXCLUDED_PLUGIN_DIRS = new Set(['node_modules', 'work', 'test', 'tests', '.git']);
const EXCLUDED_REL_FILES = new Set([
  'agy-weekly-quota/accounts.json',
  'agy-periodic-model/equiv-api-cost.json',
]);
const EXCLUDED_NM_DIRS = new Set(['test', 'tests', 'docs', 'doc', 'example', 'examples', '.github', '.nyc_output']);

function toPosix(relPath) {
  return relPath.split(path.sep).join('/');
}

function shouldExcludePluginFile(relPosix) {
  if (EXCLUDED_REL_FILES.has(relPosix)) return true;
  const base = path.posix.basename(relPosix);
  if (base === 'strings-en.json') return true;
  if (base.endsWith('.map') || base.endsWith('.log') || base.endsWith('.tmp')) return true;
  return false;
}

function shouldExcludeNodeModuleFile(fileName) {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.map') || lower.endsWith('.d.ts') || lower.endsWith('.d.mts') || lower.endsWith('.d.cts')) return true;
  if (lower.endsWith('.md') || lower.endsWith('.markdown') || lower.endsWith('.txt')) return true;
  if (lower === 'license' || lower.startsWith('license.') || lower === 'notice' || lower === 'authors') return true;
  if (lower === '.npmignore' || lower === '.eslintrc' || lower === '.prettierrc' || lower === 'tsconfig.json') return true;
  return false;
}

function walkPluginDir(absDir, relBase, outFiles) {
  const entries = fs.readdirSync(absDir, { withFileTypes: true });
  for (const ent of entries) {
    const abs = path.join(absDir, ent.name);
    const rel = toPosix(path.join(relBase, ent.name));
    if (ent.isDirectory()) {
      if (EXCLUDED_PLUGIN_DIRS.has(ent.name)) continue;
      walkPluginDir(abs, rel, outFiles);
    } else if (ent.isFile()) {
      if (shouldExcludePluginFile(rel)) continue;
      outFiles.set(rel, abs);
    }
  }
}

function resolvePackageDir(pkgName, fromDir) {
  let cur = fromDir;
  while (true) {
    const candidate = path.join(cur, 'node_modules', ...pkgName.split('/'));
    if (fs.existsSync(path.join(candidate, 'package.json'))) return candidate;
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return null;
}

function walkNodeModulePackage(pkgDir, outFiles) {
  const entries = fs.readdirSync(pkgDir, { withFileTypes: true });
  for (const ent of entries) {
    const abs = path.join(pkgDir, ent.name);
    if (ent.isDirectory()) {
      if (ent.name === 'node_modules' || EXCLUDED_NM_DIRS.has(ent.name)) continue;
      walkNodeModulePackage(abs, outFiles);
    } else if (ent.isFile()) {
      if (shouldExcludeNodeModuleFile(ent.name)) continue;
      const rel = toPosix(path.relative(ROOT_DIR, abs));
      outFiles.set(rel, abs);
    }
  }
}

function collectDependencyTree(rootPkgName, outFiles) {
  const visited = new Set();
  const queue = [{ name: rootPkgName, fromDir: ROOT_DIR }];

  while (queue.length > 0) {
    const { name, fromDir } = queue.shift();
    const pkgDir = resolvePackageDir(name, fromDir);
    if (!pkgDir) continue;
    const realDir = fs.realpathSync(pkgDir);
    if (visited.has(realDir)) continue;
    visited.add(realDir);

    walkNodeModulePackage(realDir, outFiles);

    const pkgJson = JSON.parse(fs.readFileSync(path.join(realDir, 'package.json'), 'utf8'));
    const deps = {
      ...(pkgJson.optionalDependencies || {}),
      ...(pkgJson.dependencies || {}),
    };
    for (const depName of Object.keys(deps)) {
      queue.push({ name: depName, fromDir: realDir });
    }
  }
}

function collectAllRuntimeFiles() {
  const files = new Map();

  for (const rootFile of ['package.json', 'repatch-all.mjs', 'tui-installer.mjs']) {
    const abs = path.join(ROOT_DIR, rootFile);
    if (!fs.existsSync(abs)) throw new Error(`缺少必需文件: ${abs}`);
    files.set(rootFile, abs);
  }

  for (const ent of fs.readdirSync(ROOT_DIR, { withFileTypes: true })) {
    if (ent.isDirectory() && ent.name.startsWith('agy-')) {
      walkPluginDir(path.join(ROOT_DIR, ent.name), ent.name, files);
    }
  }

  collectDependencyTree('@electron/asar', files);
  if (![...files.keys()].some((k) => k.startsWith('node_modules/@electron/asar/'))) {
    throw new Error('未找到 @electron/asar 依赖，请先运行 npm install。');
  }

  return [...files.entries()].sort((a, b) => a[0].localeCompare(b[0]));
}

function buildPayload(fileEntries) {
  const manifest = [];
  const buffers = [];
  for (const [relPath, absPath] of fileEntries) {
    const buf = fs.readFileSync(absPath);
    manifest.push({ path: relPath, size: buf.length });
    buffers.push(buf);
  }
  const headerBuf = Buffer.from(JSON.stringify(manifest), 'utf8');
  const lenBuf = Buffer.allocUnsafe(4);
  lenBuf.writeUInt32BE(headerBuf.length, 0);
  const raw = Buffer.concat([lenBuf, headerBuf, ...buffers]);
  const gzipBuf = zlib.gzipSync(raw, { level: 9 });
  const hash = crypto.createHash('sha256').update(gzipBuf).digest('hex').slice(0, 12);
  return { gzipBuf, hash, rawSize: raw.length, fileCount: manifest.length };
}

function main() {
  const fileEntries = collectAllRuntimeFiles();
  const { gzipBuf, hash, rawSize, fileCount } = buildPayload(fileEntries);

  fs.rmSync(BUILD_TMP, { recursive: true, force: true });
  fs.mkdirSync(BUILD_TMP, { recursive: true });
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });

  const payloadPath = path.join(BUILD_TMP, 'payload.bin');
  const metaPath = path.join(BUILD_TMP, 'meta.json');
  const seaConfigPath = path.join(BUILD_TMP, 'sea-config.json');
  const entryPath = path.join(ROOT_DIR, 'scripts', 'sea-entry.cjs');

  fs.writeFileSync(payloadPath, gzipBuf);
  fs.writeFileSync(
    metaPath,
    JSON.stringify({ hash, fileCount, buildTime: new Date().toISOString() }, null, 2),
    'utf8'
  );

  const seaConfig = {
    main: entryPath,
    mainFormat: 'commonjs',
    output: OUTPUT_EXE,
    assets: {
      'payload.bin': payloadPath,
      'meta.json': metaPath,
    },
    useCodeCache: false,
    disableExperimentalSEAWarning: true,
  };
  fs.writeFileSync(seaConfigPath, JSON.stringify(seaConfig, null, 2), 'utf8');

  if (fs.existsSync(OUTPUT_EXE)) {
    fs.rmSync(OUTPUT_EXE, { force: true });
  }

  console.log(`正在构建单文件 EXE（包含 ${fileCount} 个文件，原始 ${(rawSize / 1024 / 1024).toFixed(2)} MB，压缩后 ${(gzipBuf.length / 1024 / 1024).toFixed(2)} MB）...`);
  execFileSync(process.execPath, ['--build-sea', seaConfigPath], { stdio: 'inherit' });

  const exeSizeMB = (fs.statSync(OUTPUT_EXE).size / 1024 / 1024).toFixed(2);
  console.log(`构建完成: ${OUTPUT_EXE} (${exeSizeMB} MB, hash=${hash})`);
}

main();
