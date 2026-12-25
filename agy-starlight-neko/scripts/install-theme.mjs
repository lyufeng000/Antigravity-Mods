import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const THEME_SRC_ROOT = path.resolve(HERE, '..', 'theme');
export const DEFAULT_THEME_DEST = path.join(os.homedir(), '.gemini', 'config', 'plugins', 'starlight-neko-theme');

export const THEME_RUNTIME_FILES = [
  'plugin.json',
  'themes/starlight-neko-dark.json',
  'assets/logo.svg',
  'assets/home.webp',
  'assets/chat.webp',
];

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function removeExistingTarget(destDir) {
  let stat;
  try {
    stat = fs.lstatSync(destDir);
  } catch (err) {
    if (err?.code === 'ENOENT') return;
    throw err;
  }

  // Windows Junction / 符号链接必须只解除链接本身，绝不可递归删除波及源码目录。
  if (stat.isSymbolicLink()) {
    try {
      fs.rmdirSync(destDir);
    } catch {
      fs.unlinkSync(destDir);
    }
    return;
  }

  if (stat.isDirectory()) {
    const resolvedDest = fs.realpathSync(destDir).toLowerCase();
    const resolvedSrc = fs.realpathSync(THEME_SRC_ROOT).toLowerCase();
    if (resolvedDest === resolvedSrc) {
      throw new Error(`目标目录与主题源码目录指向同一路径，拒绝清理: ${destDir}`);
    }
    fs.rmSync(destDir, { recursive: true, force: true });
    return;
  }

  fs.unlinkSync(destDir);
}

/**
 * 检测 Starlight Neko 原生主题插件目录状态（未安装 / 目录联接 / 过期待同步 / 已安装）。
 */
export function inspectThemePlugin(destDir = DEFAULT_THEME_DEST) {
  let stat;
  try {
    stat = fs.lstatSync(destDir);
  } catch (err) {
    if (err?.code === 'ENOENT') {
      return {
        status: 'not_installed',
        installed: false,
        dest: destDir,
        missingFiles: [...THEME_RUNTIME_FILES],
        outdatedFiles: [],
      };
    }
    throw err;
  }

  if (stat.isSymbolicLink()) {
    return {
      status: 'junction',
      installed: false,
      dest: destDir,
      missingFiles: [],
      outdatedFiles: [],
    };
  }

  if (!stat.isDirectory()) {
    return {
      status: 'outdated',
      installed: false,
      dest: destDir,
      missingFiles: [...THEME_RUNTIME_FILES],
      outdatedFiles: [],
    };
  }

  const missingFiles = [];
  const outdatedFiles = [];
  for (const rel of THEME_RUNTIME_FILES) {
    const src = path.join(THEME_SRC_ROOT, rel);
    const dst = path.join(destDir, rel);
    if (!fs.existsSync(dst)) {
      missingFiles.push(rel);
      continue;
    }
    if (sha256File(src) !== sha256File(dst)) {
      outdatedFiles.push(rel);
    }
  }

  // 若残留旧版静态 chat-column.svg（会产生双哈基米重影），视作过期待同步清理
  const legacyChatCol = path.join(destDir, 'assets', 'chat-column.svg');
  if (fs.existsSync(legacyChatCol)) {
    outdatedFiles.push('assets/chat-column.svg(stale)');
  }

  const upToDate = missingFiles.length === 0 && outdatedFiles.length === 0;
  return {
    status: upToDate ? 'installed' : 'outdated',
    installed: upToDate,
    dest: destDir,
    missingFiles,
    outdatedFiles,
  };
}

/**
 * 安全卸载 Starlight Neko 主题插件目录。
 */
export function uninstallThemePlugin(destDir = DEFAULT_THEME_DEST) {
  try {
    fs.lstatSync(destDir);
  } catch (err) {
    if (err?.code === 'ENOENT') return { removed: false, dest: destDir };
    throw err;
  }
  removeExistingTarget(destDir);
  return { removed: true, dest: destDir };
}

/**
 * 将 Starlight Neko 主题插件同步复制为真实目录（避免 Windows Junction 被扫描器忽略）。
 */
export function installThemePlugin(destDir = DEFAULT_THEME_DEST) {
  removeExistingTarget(destDir);
  fs.mkdirSync(destDir, { recursive: true });

  for (const rel of THEME_RUNTIME_FILES) {
    const src = path.join(THEME_SRC_ROOT, rel);
    const dst = path.join(destDir, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
  }

  return { src: THEME_SRC_ROOT, dest: destDir, files: [...THEME_RUNTIME_FILES] };
}

function isMainModule() {
  if (!process.argv[1]) return false;
  return path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
}

if (isMainModule()) {
  const customDest = process.argv[2];
  const res = installThemePlugin(customDest || DEFAULT_THEME_DEST);
  console.log(`Installed ${res.files.length} theme files to ${res.dest}`);
}
