'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const zlib = require('node:zlib');
const { createRequire } = require('node:module');

// 兼容 repatch-all.mjs runPreflight() 调用 process.execPath --check <scriptPath>
if (process.argv[2] === '--check' && process.argv[3]) {
  const target = process.argv[3];
  if (!fs.existsSync(target)) {
    console.error(`找不到待校验脚本: ${target}`);
    process.exit(1);
  }
  if (target.endsWith('.js') || target.endsWith('.cjs')) {
    try {
      const code = fs.readFileSync(target, 'utf8');
      new vm.Script(code, { filename: target });
    } catch (err) {
      console.error(err && err.stack ? err.stack : String(err));
      process.exit(1);
    }
  }
  process.exit(0);
}

function unpackPayload(payloadBuf, destDir) {
  const raw = zlib.gunzipSync(payloadBuf);
  const headerLen = raw.readUInt32BE(0);
  const headerEnd = 4 + headerLen;
  const manifest = JSON.parse(raw.subarray(4, headerEnd).toString('utf8'));
  let offset = headerEnd;
  for (const entry of manifest) {
    const outPath = path.join(destDir, entry.path);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, raw.subarray(offset, offset + entry.size));
    offset += entry.size;
  }
}

function ensureRuntimeExtracted() {
  const sea = require('node:sea');
  if (!sea.isSea()) {
    throw new Error('当前不是 SEA 单文件运行环境，请通过打包后的 EXE 启动或直接运行 node tui-installer.mjs。');
  }
  const meta = JSON.parse(sea.getAsset('meta.json', 'utf8'));
  const baseDir = path.join(process.env.LOCALAPPDATA || os.tmpdir(), 'antigravity-mods', 'runtime');
  const runtimeDir = path.join(baseDir, meta.hash);
  const readyMarker = path.join(runtimeDir, '.ready');

  if (!fs.existsSync(readyMarker)) {
    fs.mkdirSync(baseDir, { recursive: true });
    const stageDir = path.join(baseDir, `.tmp-${meta.hash}-${process.pid}`);
    try {
      fs.rmSync(stageDir, { recursive: true, force: true });
      fs.mkdirSync(stageDir, { recursive: true });
      const payloadBuf = Buffer.from(sea.getAsset('payload.bin'));
      unpackPayload(payloadBuf, stageDir);
      fs.writeFileSync(path.join(stageDir, '.ready'), `${meta.hash}\n`, 'utf8');
      if (!fs.existsSync(readyMarker)) {
        fs.rmSync(runtimeDir, { recursive: true, force: true });
        fs.renameSync(stageDir, runtimeDir);
      }
    } finally {
      fs.rmSync(stageDir, { recursive: true, force: true });
    }
  }

  // 静默清理旧版本遗留的运行时目录
  try {
    for (const name of fs.readdirSync(baseDir)) {
      if (name === meta.hash || name.startsWith('.tmp-')) continue;
      fs.rmSync(path.join(baseDir, name), { recursive: true, force: true });
    }
  } catch { /* 清理失败不影响主流程 */ }

  return runtimeDir;
}

function waitForKeyOnError() {
  return new Promise((resolve) => {
    if (!process.stdin.isTTY || !process.stdout.isTTY) {
      resolve();
      return;
    }
    console.error('\n按任意键退出...');
    try {
      process.stdin.setRawMode(true);
      process.stdin.resume();
      process.stdin.once('data', () => {
        try { process.stdin.setRawMode(false); } catch {}
        process.stdin.pause();
        resolve();
      });
    } catch {
      resolve();
    }
  });
}

async function main() {
  const runtimeDir = ensureRuntimeExtracted();

  // 将纯净备份与用户配置固定在用户目录，避免随临时运行时目录清理丢失
  const dataRoot = path.join(os.homedir(), '.antigravity-mods');
  const backupDir = path.join(dataRoot, '.backup');
  if (!process.env.AGY_BACKUP_DIR) process.env.AGY_BACKUP_DIR = backupDir;
  if (!process.env.AGY_ZH_BACKUP_DIR) process.env.AGY_ZH_BACKUP_DIR = backupDir;
  if (!process.env.AGY_QUOTA_CONFIG_FILE) process.env.AGY_QUOTA_CONFIG_FILE = path.join(dataRoot, 'accounts.json');
  if (!process.env.AGY_EQUIV_COST_FILE) process.env.AGY_EQUIV_COST_FILE = path.join(dataRoot, 'equiv-api-cost.json');

  process.chdir(runtimeDir);
  if (process.stdout.isTTY) {
    process.stdout.write('\x1b]0;Antigravity 插件安装\x07');
  }

  const runtimeRequire = createRequire(path.join(runtimeDir, 'package.json'));
  const mod = runtimeRequire('./tui-installer.mjs');
  const preview = process.argv.includes('--preview');
  if (process.argv.includes('--check')) {
    mod.runCliCheck({ preview });
  } else {
    mod.startInteractive({ preview });
  }
}

main().catch(async (err) => {
  console.error(`启动失败: ${err && err.stack ? err.stack : String(err)}`);
  if (!process.argv.includes('--check')) {
    await waitForKeyOnError();
  }
  process.exit(1);
});
