// 检查星喵主题与输入框挂件状态、宿主版本、共存补丁与备份状态。
// 用法：node check.mjs [--json]
import fs from 'node:fs';
import { ASAR, appInfo } from './lib/app.mjs';
import {
  PROJECT_DIR, PRELOAD_SCRIPT, CHIBI_ASSET,
  isPatched, backupList, parseArgs,
} from './lib/common.mjs';
import { DEFAULT_THEME_DEST, inspectThemePlugin } from '../scripts/install-theme.mjs';

const args = parseArgs();
const themeState = inspectThemePlugin(DEFAULT_THEME_DEST);
const r = {
  projectDir: PROJECT_DIR,
  asar: ASAR,
  preloadScriptExists: fs.existsSync(PRELOAD_SCRIPT),
  chibiAssetExists: fs.existsSync(CHIBI_ASSET),
  themeStatus: themeState.status,
  themeInstalled: themeState.installed,
  themeDest: themeState.dest,
};

try {
  r.version = appInfo(ASAR).version;
  r.preloadPatched = isPatched(ASAR);
  r.installed = r.preloadPatched && r.themeInstalled;
} catch (e) {
  r.error = `读取 app.asar 失败：${e.message}`;
}

r.backup = backupList().map((b) => ({
  version: b.version,
  file: b.file,
  matches: b.version === r.version,
}));

if (args.has('--json')) {
  console.log(JSON.stringify(r, null, 2));
} else {
  const L = [];
  L.push(`项目目录：${r.projectDir}`);
  L.push(`安装包：${r.asar}`);
  L.push(`资源文件：preload=${r.preloadScriptExists ? '就绪' : '缺失'}，chibi=${r.chibiAssetExists ? '就绪' : '缺失'}`);
  if (r.error) {
    L.push(r.error);
  } else {
    L.push(`版本：${r.version}    挂件注入：${r.preloadPatched ? '已注入' : '未注入'}    主题插件：${r.themeStatus}`);
  }
  L.push(`备份：${r.backup.length ? r.backup.map((b) => `${b.version}${b.matches ? '(匹配)' : '(旧版)'}`).join(', ') : '无'}`);
  console.log(L.join('\n'));
}
