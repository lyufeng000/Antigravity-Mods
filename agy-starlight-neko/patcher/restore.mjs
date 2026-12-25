// 卸载星喵输入框挂件与原生主题插件：若包内仍含其他补丁则仅剥离本模块重打包；否则还原纯净备份。
// 用法：node restore.mjs [--wait-exit] [--relaunch]
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ASAR, EXE, appInfo } from './lib/app.mjs';
import { loadDep } from './lib/deps.mjs';
import {
  WORK_ROOT, PRELOAD, MARK_BEGIN, MARK_END, ANY_PATCH_RE,
  log, rmWork, isPatched, hasAnyPatch, headerFiles, runningCount, waitExit, relaunch, backupList, replaceFile, isEntry, parseArgs,
} from './lib/common.mjs';
import { stripStarlightNekoBlock, unpackGlob, syncExecutable, compareHeaders } from './patch.mjs';
import { DEFAULT_THEME_DEST, uninstallThemePlugin } from '../scripts/install-theme.mjs';

const asar = loadDep('@electron/asar');
const args = parseArgs();

async function stripOnlyStarlightNeko() {
  const work = path.join(WORK_ROOT, `restore-${process.pid}`);
  rmWork(work);
  const extractDir = path.join(work, 'src');
  const outAsar = path.join(work, 'out', 'app.asar');
  try {
    asar.uncacheAll?.();
    asar.extractAll(ASAR, extractDir);
    const preloadFile = path.join(extractDir, ...PRELOAD.split('/'));

    const cleanPreload = stripStarlightNekoBlock(fs.readFileSync(preloadFile, 'utf8'));
    if (cleanPreload.includes(MARK_BEGIN) || cleanPreload.includes(MARK_END)) {
      throw new Error('preload.js 中的星喵挂件注入块不完整，无法安全剥离');
    }
    fs.writeFileSync(preloadFile, cleanPreload.replace(/\s*$/, '\n'));
    execFileSync(process.execPath, ['--check', preloadFile], { stdio: 'pipe' });

    const origFiles = headerFiles(ASAR);
    const unpack = unpackGlob(extractDir, origFiles);
    await asar.createPackageWithOptions(extractDir, outAsar, unpack ? { unpack } : {});
    syncExecutable(ASAR, outAsar);

    const cmp = compareHeaders(ASAR, outAsar);
    if (cmp.errs.length) throw new Error('剥离后包头校验失败：\n  ' + cmp.errs.slice(0, 20).join('\n  '));
    replaceFile(outAsar, ASAR);
    if (isPatched(ASAR)) throw new Error('剥离后仍检测到星喵挂件注入块');
    log('已剥离星喵挂件注入块（保留其他补丁模块）');
  } finally {
    rmWork(work);
  }
}

async function main() {
  log(`===== agy-starlight-neko restore 开始 目标 ${ASAR}`);
  if (args.has('--wait-exit')) await waitExit(EXE);
  const { version } = appInfo();
  const patched = isPatched(ASAR);
  const backups = backupList();
  const mine = backups.find((b) => b.version === version);
  log(`当前版本 ${version}，${patched ? '已' : '未'}打星喵挂件补丁；备份：${backups.map((b) => b.version).join(', ') || '无'}`);

  if (patched) {
    asar.uncacheAll?.();
    const preload = asar.extractFile(ASAR, PRELOAD).toString('utf8');
    const strippedPreload = stripStarlightNekoBlock(preload);
    const otherPatchesRemain = ANY_PATCH_RE.test(strippedPreload);

    if (otherPatchesRemain) {
      if (runningCount(EXE)) throw new Error('Antigravity 正在运行，请先退出，或加 --wait-exit');
      await stripOnlyStarlightNeko();
    } else if (!mine) {
      log('失败：没有可用的纯净备份，无法还原');
      process.exitCode = 1;
    } else {
      if (runningCount(EXE)) throw new Error('Antigravity 正在运行，请先退出，或加 --wait-exit');
      if (hasAnyPatch(mine.file)) throw new Error('备份文件本身含注入块，拒绝还原');
      replaceFile(mine.file, ASAR);
      if (isPatched(ASAR)) throw new Error('还原后仍检测到星喵挂件注入块');
      log(`已用 ${mine.file} 还原`);
    }
  } else {
    log('当前未注入星喵挂件补丁');
  }

  const rmTheme = uninstallThemePlugin(DEFAULT_THEME_DEST);
  if (rmTheme.removed) log(`已移除星喵原生主题插件：${rmTheme.dest}`);

  if (args.has('--relaunch')) relaunch(EXE);
  log('===== agy-starlight-neko restore 结束');
}

if (isEntry(import.meta.url)) {
  main().catch((e) => { log(`失败：${e.stack || e.message}`); process.exit(1); });
}
