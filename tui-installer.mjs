// Antigravity Mods TUI 插件安装向导（支持真实生效、--preview 空壳预览与 --check 自检）
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { EXE, LS_EXE, TEMP_ROOT } from './agy-zh-cn/patcher/lib/app.mjs';
import { runningCount, relaunch } from './agy-zh-cn/patcher/lib/common.mjs';
import { runningLsCount } from './agy-zh-title/patcher/lib/common.mjs';
import {
  inspectState,
  applyCombinedPatch,
  restoreCleanOriginal,
  runPreflight,
} from './repatch-all.mjs';

export const PLUGINS = [
  {
    id: 'zh-cn',
    name: '简体中文界面（已弃用）',
    target: 'app.asar',
    needsRestart: true,
    deprecated: true,
    summary: '已弃用，推荐官方中文 Ctrl+Alt+Shift+L',
    detail: '已弃用且不再维护：官方已内置简体中文。仍可手动勾选，开启官方中文后仅做补漏。',
  },
  {
    id: 'weekly-quota',
    name: '左下角周额度插槽',
    target: 'app.asar',
    needsRestart: true,
    summary: '左下角展示账号周额度',
    detail: '在左下角设置按钮上方展示当前及已记录账号的周额度，不额外发起网络请求。',
  },
  {
    id: 'file-menu',
    name: '本地文件增强右键菜单',
    target: 'app.asar',
    needsRestart: true,
    summary: '文件复制、定位与默认程序打开',
    detail: '增强本地文件右键菜单，支持复制文件、复制路径、定位文件夹与默认程序打开。',
  },
  {
    id: 'token-meter',
    name: '实时 Tokens 与速度统计',
    target: 'app.asar',
    needsRestart: true,
    summary: '输入框下方显示速度与用量',
    detail: '在输入框下方实时显示输出速度（tok/s）、上下文占比与日/周 Token 消耗。',
  },
  {
    id: 'periodic-model',
    name: '周期表模型选择器',
    target: 'app.asar',
    needsRestart: true,
    summary: '周期表模型视图与等效费用',
    detail: '将模型选择面板改为 Gemini 4 周期表视图，展示分桶额度饼图与等效月 API 费用。',
  },
  {
    id: 'win-notify',
    name: 'Windows 通知点击跳转',
    target: 'app.asar',
    needsRestart: true,
    summary: '修复通知点击跳转对应窗口',
    detail: '点击 Windows 系统通知时，直接跳转并激活对应的 Antigravity 窗口。',
  },
  {
    id: 'starlight-neko',
    name: '星喵主题与输入框挂件',
    target: 'app.asar + 主题',
    needsRestart: true,
    summary: '曜石黑深空星空主题 + 动态趴框哈基米',
    detail: '同步安装 Starlight Neko 曜石黑星空原生主题，并在输入框右上角挂载实时跟随的 Q 版哈基米（换行贴图永不遮挡、100% 凝实）。',
  },
  {
    id: 'zh-title',
    name: '中文对话标题',
    target: 'language_server.exe',
    needsRestart: true,
    summary: '新建对话自动生成中文标题',
    detail: '新建对话时自动生成简体中文标题。',
  },
  {
    id: 'zh-steps',
    name: '中文步骤与状态卡片',
    target: 'language_server.exe',
    needsRestart: true,
    summary: '步骤与状态卡片显示为中文',
    detail: '步骤清单、焦点状态与 Swarm 面板内容默认显示为简体中文。',
  },
  {
    id: 'compact-retitle',
    name: '压缩后自动重命名',
    target: '原生插件',
    needsRestart: false,
    summary: '压缩对话后自动更新中文标题（免重启）',
    detail: '对话压缩后自动刷新中文标题，立即生效，无需重启客户端。',
  },
];

export const CLOSE_STRATEGIES = [
  {
    id: 'kill',
    label: '自动关闭并重开',
    desc: '立即关闭 Antigravity，完成后自动重新打开',
  },
  {
    id: 'manual',
    label: '手动关闭后重开',
    desc: '等你手动关闭全部窗口后，自动完成并打开',
  },
];

const STEP_NAV = [
  { key: 'select', num: 1, label: '选插件' },
  { key: 'confirm', num: 2, label: '确认' },
  { key: 'execute', num: 3, label: '执行' },
];

const ANSI_RE = /\x1b\[[0-9;]*m/g;
const C = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  cyan: '\x1b[36m',
  green: '\x1b[32m',
  brightGreen: '\x1b[92m',
  red: '\x1b[91m',
  gray: '\x1b[90m',
  white: '\x1b[97m',
  hlBg: '\x1b[48;5;236m',
};

const INCOMPAT_TITLE_STATUS = new Set(['prompt_changed', 'not_found', 'ambiguous', 'missing', 'error']);
const INCOMPAT_STEPS_STATUS = new Set(['prompt_changed', 'not_found', 'ambiguous', 'overlap', 'missing', 'error']);
export const TUI_LOG_FILE = path.join(TEMP_ROOT, 'agy-repatch', 'tui.log');

export function stripAnsi(str) {
  return String(str ?? '').replace(ANSI_RE, '');
}

function isWideCodePoint(cp) {
  if (cp < 0x1100) return false;
  return (
    (cp >= 0x1100 && cp <= 0x115f) ||
    cp === 0x2329 ||
    cp === 0x232a ||
    (cp >= 0x2e80 && cp <= 0x303e) ||
    (cp >= 0x3040 && cp <= 0xa4cf) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe10 && cp <= 0xfe19) ||
    (cp >= 0xfe30 && cp <= 0xfe6f) ||
    (cp >= 0xff01 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x20000 && cp <= 0x3fffd)
  );
}

export function displayWidth(str) {
  const plain = stripAnsi(str);
  let width = 0;
  for (const ch of plain) {
    const cp = ch.codePointAt(0);
    if (cp === undefined || cp < 0x20 || (cp >= 0x7f && cp < 0xa0)) continue;
    width += isWideCodePoint(cp) ? 2 : 1;
  }
  return width;
}

export function truncate(str, maxWidth) {
  if (maxWidth <= 0) return '';
  if (displayWidth(str) <= maxWidth) return str;
  const plain = stripAnsi(str);
  const ellipsis = maxWidth >= 3 ? '...' : '.'.repeat(maxWidth);
  const limit = maxWidth - ellipsis.length;
  let out = '';
  let w = 0;
  for (const ch of plain) {
    const cw = isWideCodePoint(ch.codePointAt(0)) ? 2 : 1;
    if (w + cw > limit) break;
    out += ch;
    w += cw;
  }
  return out + ellipsis;
}

export function padRight(str, targetWidth) {
  const truncated = displayWidth(str) > targetWidth ? truncate(str, targetWidth) : String(str ?? '');
  const diff = Math.max(0, targetWidth - displayWidth(truncated));
  return truncated + ' '.repeat(diff);
}

export function wrapText(str, maxWidth) {
  if (maxWidth <= 4) return [truncate(str, maxWidth)];
  const plain = String(str ?? '');
  if (displayWidth(plain) <= maxWidth) return [plain];
  const lines = [];
  let current = '';
  let w = 0;
  for (const ch of plain) {
    const cw = isWideCodePoint(ch.codePointAt(0)) ? 2 : 1;
    if (w + cw > maxWidth) {
      lines.push(current);
      current = ch;
      w = cw;
    } else {
      current += ch;
      w += cw;
    }
  }
  if (current) lines.push(current);
  return lines;
}

export function runAutoCompatCheck({ preview = false } = {}) {
  if (preview) {
    return {
      version: '2.42.0',
      ok: true,
      notFound: false,
      error: '',
      installedIds: PLUGINS.map((p) => p.id),
      incompatibleIds: [],
      preview: true,
    };
  }

  try {
    const st = inspectState();
    const installedIds = PLUGINS
      .filter((p) => Boolean(st.patches?.[p.id]?.installed))
      .map((p) => p.id);
    const incompatibleIds = [];
    if (INCOMPAT_TITLE_STATUS.has(st.zhTitleStatus)) incompatibleIds.push('zh-title');
    if (INCOMPAT_STEPS_STATUS.has(st.zhStepsStatus)) incompatibleIds.push('zh-steps');

    return {
      version: st.version || 'unknown',
      ok: incompatibleIds.length === 0,
      notFound: false,
      error: '',
      installedIds,
      incompatibleIds,
      runningAppProcs: st.runningAppProcs || 0,
      runningLsProcs: st.runningLsProcs || 0,
      preview: false,
    };
  } catch (err) {
    return {
      version: '未安装',
      ok: false,
      notFound: true,
      error: err?.message || String(err),
      installedIds: [],
      incompatibleIds: [],
      preview: false,
    };
  }
}

export function createInitialState(compat = runAutoCompatCheck({ preview: false }), opts = {}) {
  const preview = Boolean(opts.preview ?? compat?.preview);
  const notFound = Boolean(compat?.notFound);
  const installed = new Set(compat?.installedIds || []);
  const incompatible = new Set(compat?.incompatibleIds || []);
  const initialSelected = new Set(installed);
  // 首次安装（本机尚未装过任何插件）默认预勾选全部兼容项，方便直接回车一键启用
  const selected =
    !notFound && installed.size === 0
      ? new Set(PLUGINS.filter((p) => !incompatible.has(p.id) && !p.deprecated).map((p) => p.id))
      : new Set(installed);

  return {
    step: 'select',
    preview,
    cursorIndex: 0,
    compat: {
      version: compat?.version || 'unknown',
      ok: compat?.ok !== false && incompatible.size === 0 && !notFound,
      notFound,
      error: compat?.error || '',
      incompatibleIds: [...incompatible],
    },
    initialSelected,
    selected,
    strategyIndex: 0,
    closeStrategy: 'kill',
    execSteps: [],
    execTick: 0,
    execCompleted: false,
    execError: '',
    execDoneMessage: '',
    execLogFile: TUI_LOG_FILE,
  };
}

export function getSelectedPlugins(state) {
  return PLUGINS.filter((p) => state.selected.has(p.id));
}

export function getRemovedPlugins(state) {
  const initial = state.initialSelected || new Set();
  return PLUGINS.filter((p) => initial.has(p.id) && !state.selected.has(p.id));
}

export function requiresRestart(state) {
  if (state.selected.size === 0) return true;
  const touched = [...getSelectedPlugins(state), ...getRemovedPlugins(state)];
  return touched.some((p) => p.needsRestart);
}

export function buildCommandPreview(state) {
  const selectedIds = getSelectedPlugins(state).map((p) => p.id);
  const needsRestart = requiresRestart(state);
  const cmds = [];

  if (selectedIds.length === 0) {
    cmds.push('node repatch-all.mjs restore --dry-only');
    cmds.push('node repatch-all.mjs restore');
  } else {
    // 不带筛选参数的全量命令不含已弃用项，因此只有恰好等于默认集合时才省略 --only
    const defaultIds = PLUGINS.filter((p) => !p.deprecated).map((p) => p.id);
    const isDefaultSet = selectedIds.length === defaultIds.length && defaultIds.every((id) => selectedIds.includes(id));
    const filterFlag = isDefaultSet ? '' : ` --only ${selectedIds.join(',')}`;
    cmds.push(`node repatch-all.mjs patch${filterFlag} --dry-only`);
    cmds.push(`node repatch-all.mjs patch${filterFlag}`);
  }

  if (needsRestart && state.closeStrategy === 'kill') {
    cmds.push('taskkill /F /IM Antigravity.exe /T');
    cmds.push('taskkill /F /IM language_server.exe /T');
  }

  return cmds;
}

export function buildPlanSteps(state) {
  const needsRestart = requiresRestart(state);

  if (!needsRestart) {
    return [
      { label: '检查插件目录', status: 'pending' },
      { label: '应用更改（免重启）', status: 'pending' },
    ];
  }

  if (state.closeStrategy === 'manual') {
    return [
      { label: '检查当前版本兼容性', status: 'pending' },
      { label: '等待手动关闭 Antigravity', status: 'pending' },
      { label: '应用更改并重新打开', status: 'pending' },
    ];
  }

  return [
    { label: '检查当前版本兼容性', status: 'pending' },
    { label: '关闭 Antigravity', status: 'pending' },
    { label: '应用更改并重新打开', status: 'pending' },
  ];
}

export function renderScreen(state, dims = {}) {
  const cols = Number(dims.cols || process.stdout.columns || 96);
  const rows = Number(dims.rows || process.stdout.rows || 28);
  const boxWidth = Math.max(cols - 1, 68);
  const innerWidth = boxWidth - 6;
  const targetHeight = Math.max(rows, 20);

  const hr = (left, right) => `${C.gray}${left}${'─'.repeat(boxWidth - 2)}${right}${C.reset}`;
  const row = (content = '', opts = {}) => {
    const padded = padRight(content, innerWidth);
    if (opts.highlight) {
      const highlighted = `${C.hlBg}${padded.replace(/\x1b\[0m/g, `${C.reset}${C.hlBg}`)}${C.reset}`;
      return `${C.gray}│${C.reset}${C.hlBg}  ${highlighted}  ${C.reset}${C.gray}│${C.reset}`;
    }
    return `${C.gray}│${C.reset}  ${padded}  ${C.gray}│${C.reset}`;
  };
  const blank = () => row('');

  const topLines = [];
  const bodyLines = [];
  const bottomLines = [];

  // Top Header
  topLines.push(hr('╭', '╮'));
  const titleLeft = `${C.bold}${C.white}Antigravity 插件安装${C.reset}`;
  const compatInfo = state.compat || { version: 'unknown', ok: true, notFound: false, incompatibleIds: [] };
  const previewSuffix = state.preview ? ` ${C.gray}· 预览${C.reset}` : '';
  const badgeRight = compatInfo.notFound
    ? `${C.red}未检测到 Antigravity${C.reset}${previewSuffix}`
    : compatInfo.ok
      ? `${C.gray}v${compatInfo.version} · ${C.green}兼容${C.reset}${previewSuffix}`
      : `${C.gray}v${compatInfo.version} · ${C.red}部分不兼容${C.reset}${previewSuffix}`;
  const gap = Math.max(1, innerWidth - displayWidth(titleLeft) - displayWidth(badgeRight));
  topLines.push(row(`${titleLeft}${' '.repeat(gap)}${badgeRight}`));

  // Step Navigation Bar
  const curIdx = STEP_NAV.findIndex((s) => s.key === state.step);
  const navParts = STEP_NAV.map((s, i) => {
    if (i < curIdx) return `${C.green}${s.num}. ${s.label}${C.reset}`;
    if (i === curIdx) return `${C.cyan}${s.num}.${C.reset} ${C.bold}${C.white}${s.label}${C.reset}`;
    return `${C.gray}${s.num}. ${s.label}${C.reset}`;
  });
  topLines.push(row(navParts.join(`  ${C.gray}/${C.reset}  `)));
  topLines.push(hr('├', '┤'));

  // Step Body
  if (state.step === 'select' && compatInfo.notFound) {
    bodyLines.push(row(`${C.red}未检测到 Antigravity 安装目录${C.reset}`));
    bodyLines.push(blank());
    for (const wline of wrapText(compatInfo.error || '请先安装 Antigravity 客户端后重试。', innerWidth)) {
      bodyLines.push(row(`${C.gray}${wline}${C.reset}`));
    }
  } else if (state.step === 'select') {
    const selCount = state.selected.size;
    const removedCount = getRemovedPlugins(state).length;
    const hasInstalled = (state.initialSelected?.size || 0) > 0;
    const intentText =
      selCount === 0
        ? hasInstalled
          ? `已选 0/${PLUGINS.length} · 将还原官方原版`
          : `已选 0/${PLUGINS.length} · 未选择插件`
        : selCount === PLUGINS.length && removedCount === 0
          ? `已选 ${PLUGINS.length}/${PLUGINS.length} · 全部启用`
          : removedCount > 0
            ? `已选 ${selCount}/${PLUGINS.length} · 启用 ${selCount} 项 / 移除 ${removedCount} 项`
            : `已选 ${selCount}/${PLUGINS.length} · 启用 ${selCount} 项`;
    const leftHead = `${C.bold}${C.white}选择要启用的插件${C.reset}`;
    const rightHead = `${C.gray}${intentText}${C.reset}`;
    const headGap = Math.max(1, innerWidth - displayWidth(leftHead) - displayWidth(rightHead));
    bodyLines.push(row(`${leftHead}${' '.repeat(headGap)}${rightHead}`));
    bodyLines.push(blank());

    const leftColWidth = 28; // "> [✓] " (6) + name (22)
    const summaryWidth = Math.max(0, innerWidth - leftColWidth - 2);

    PLUGINS.forEach((p, idx) => {
      const focused = idx === state.cursorIndex;
      const checked = state.selected.has(p.id);
      const incompat = (compatInfo.incompatibleIds || []).includes(p.id);
      const pointer = focused ? `${C.cyan}>${C.reset}` : ' ';
      const box = checked ? `${C.brightGreen}[✓]${C.reset}` : `${C.gray}[ ]${C.reset}`;
      const nameTxt = padRight(p.name, 22);
      const nameColored = focused
        ? `${C.bold}${C.white}${nameTxt}${C.reset}`
        : checked
          ? `${C.white}${nameTxt}${C.reset}`
          : `${C.gray}${nameTxt}${C.reset}`;

      let lineStr = `${pointer} ${box} ${nameColored}`;
      if (summaryWidth >= 10) {
        const sumColor = focused ? C.white : C.gray;
        if (incompat && summaryWidth >= 18) {
          lineStr += `  ${C.red}[不兼容]${C.reset} ${sumColor}${padRight(p.summary, summaryWidth - 9)}${C.reset}`;
        } else if (incompat) {
          lineStr += `  ${C.red}${padRight('[不兼容]', summaryWidth)}${C.reset}`;
        } else {
          lineStr += `  ${sumColor}${padRight(p.summary, summaryWidth)}${C.reset}`;
        }
      }
      bodyLines.push(row(lineStr, { highlight: focused }));
    });

    bottomLines.push(hr('├', '┤'));
    const cur = PLUGINS[state.cursorIndex];
    for (const wline of wrapText(cur.detail, innerWidth)) {
      bottomLines.push(row(`${C.gray}${wline}${C.reset}`));
    }
  } else if (state.step === 'confirm') {
    const selectedList = getSelectedPlugins(state);
    const removedList = getRemovedPlugins(state);
    const needsRestart = requiresRestart(state);

    if (selectedList.length === 0) {
      bodyLines.push(row(`${C.gray}还原原版${C.reset}  ${C.white}移除全部插件，恢复官方原版${C.reset}`));
    } else {
      const enabledLabel = `启用 (${selectedList.length})`;
      const enabledPad = ' '.repeat(displayWidth(enabledLabel) + 2);
      const enabledNames = selectedList.map((p) => p.name).join('、');
      const wrappedEnabled = wrapText(enabledNames, innerWidth - displayWidth(enabledLabel) - 2);
      bodyLines.push(row(`${C.gray}${enabledLabel}${C.reset}  ${C.white}${wrappedEnabled[0] || ''}${C.reset}`));
      for (let i = 1; i < wrappedEnabled.length; i++) {
        bodyLines.push(row(`${enabledPad}${C.white}${wrappedEnabled[i]}${C.reset}`));
      }
      if (removedList.length > 0) {
        const removedLabel = `移除 (${removedList.length})`;
        const removedPad = ' '.repeat(displayWidth(removedLabel) + 2);
        const removedNames = removedList.map((p) => p.name).join('、');
        const wrappedRemoved = wrapText(removedNames, innerWidth - displayWidth(removedLabel) - 2);
        bodyLines.push(row(`${C.gray}${removedLabel}${C.reset}  ${C.gray}${wrappedRemoved[0] || ''}${C.reset}`));
        for (let i = 1; i < wrappedRemoved.length; i++) {
          bodyLines.push(row(`${removedPad}${C.gray}${wrappedRemoved[i]}${C.reset}`));
        }
      }
      if (!needsRestart) {
        bodyLines.push(row(`${C.gray}无需重启${C.reset}  ${C.green}立即生效${C.reset}`));
      }
    }

    if (needsRestart) {
      bodyLines.push(blank());
      bodyLines.push(row(`${C.bold}${C.white}关闭方式${C.reset}`));
      CLOSE_STRATEGIES.forEach((st, idx) => {
        const active = idx === state.strategyIndex;
        const pointer = active ? `${C.cyan}>${C.reset}` : ' ';
        const radio = active ? `${C.brightGreen}(✓)${C.reset}` : `${C.gray}( )${C.reset}`;
        const label = active ? `${C.bold}${C.white}${st.label}${C.reset}` : `${C.white}${st.label}${C.reset}`;
        bodyLines.push(row(`${pointer} ${radio} ${label}`, { highlight: active }));
        bodyLines.push(row(`      ${C.gray}${st.desc}${C.reset}`));
      });
    }
  } else if (state.step === 'execute') {
    const spinner = ['-', '\\', '|', '/'][state.execTick % 4];
    state.execSteps.forEach((s) => {
      let badge;
      if (s.status === 'done') badge = `${C.brightGreen}[完成]${C.reset}`;
      else if (s.status === 'failed') badge = `${C.red}[失败]${C.reset}`;
      else if (s.status === 'running') badge = `${C.cyan}[进行中 ${spinner}]${C.reset}`;
      else badge = `${C.gray}[等待]${C.reset}`;
      const labelColor = s.status === 'pending' ? C.gray : s.status === 'failed' ? C.red : C.white;
      bodyLines.push(row(`  ${badge}  ${labelColor}${s.label}${C.reset}`));
    });
    if (state.execError) {
      bodyLines.push(blank());
      const errLines = wrapText(`失败: ${state.execError}`, innerWidth - 2);
      for (const el of errLines) {
        bodyLines.push(row(`  ${C.red}${el}${C.reset}`));
      }
      for (const ll of wrapText(`日志: ${state.execLogFile || TUI_LOG_FILE}`, innerWidth - 2)) {
        bodyLines.push(row(`  ${C.gray}${ll}${C.reset}`));
      }
    } else if (state.execCompleted) {
      bodyLines.push(blank());
      const doneText = state.preview
        ? '演示完成（预览模式，未改动文件）'
        : state.execDoneMessage || '操作完成';
      bodyLines.push(row(`  ${C.green}${doneText}${C.reset}`));
    }
  }

  // Bottom Shortcut Bar
  bottomLines.push(hr('├', '┤'));
  let help = '';
  if (state.step === 'select' && compatInfo.notFound) {
    help = 'Enter / Q 退出';
  } else if (state.step === 'select') {
    help = '↑/↓ 移动  Space 勾选  1-9 快选  A 全选/清空  I 反选  Enter 下一步  Q 退出';
  } else if (state.step === 'confirm') {
    help = requiresRestart(state)
      ? '↑/↓ 切换关闭方式  |  Enter 开始执行  |  Esc 返回  |  Q 退出'
      : 'Enter 开始执行  |  Esc 返回  |  Q 退出';
  } else if (state.step === 'execute') {
    if (state.execCompleted || state.execError) {
      help = 'R 返回选插件  |  Enter / Q 退出';
    } else if (state.preview) {
      help = 'Enter / Space 跳过动画  |  Q 退出';
    } else {
      help = 'Q / Ctrl+C 取消并退出';
    }
  }
  bottomLines.push(row(`${C.gray}${help}${C.reset}`));
  bottomLines.push(hr('╰', '╯'));

  const padLines = Math.max(0, targetHeight - topLines.length - bodyLines.length - bottomLines.length);
  const filler = Array.from({ length: padLines }, () => blank());

  return [...topLines, ...bodyLines, ...filler, ...bottomLines].join('\n');
}

function appendTuiLog(lines) {
  try {
    fs.mkdirSync(path.dirname(TUI_LOG_FILE), { recursive: true });
    const stamp = new Date().toISOString();
    const text = lines.map((l) => `[${stamp}] ${l}`).join('\n') + '\n';
    fs.appendFileSync(TUI_LOG_FILE, text, 'utf8');
  } catch { /* 写日志失败不影响主流程 */ }
}

async function withCapturedConsole(fn) {
  const captured = [];
  const origLog = console.log;
  const origWarn = console.warn;
  const origError = console.error;
  const push = (...args) => captured.push(args.map((a) => String(a)).join(' '));
  console.log = push;
  console.warn = push;
  console.error = push;
  try {
    return await fn();
  } finally {
    console.log = origLog;
    console.warn = origWarn;
    console.error = origError;
    if (captured.length > 0) appendTuiLog(captured);
  }
}

function killAntigravityProcesses() {
  if (process.platform !== 'win32') return;
  for (const imageName of ['Antigravity.exe', 'language_server.exe']) {
    try {
      execFileSync('taskkill.exe', ['/F', '/IM', imageName, '/T'], {
        stdio: 'ignore',
        windowsHide: true,
      });
    } catch { /* 进程未运行或已退出时 taskkill 返回非 0，直接忽略 */ }
  }
}

function totalRunningProcs() {
  return runningCount(EXE) + runningLsCount(LS_EXE);
}

async function waitForProcessesExit({ onTick, timeoutMs, shouldCancel }) {
  const t0 = Date.now();
  let count = totalRunningProcs();
  if (onTick) onTick(count);
  while (count > 0) {
    if (shouldCancel()) throw new Error('已取消等待');
    if (timeoutMs && Date.now() - t0 > timeoutMs) {
      throw new Error('等待 Antigravity 进程关闭超时');
    }
    await new Promise((r) => setTimeout(r, 500));
    count = totalRunningProcs();
    if (onTick) onTick(count);
  }
  // 进程刚退出时文件句柄可能尚未完全释放，额外等待并复检一次
  if (Date.now() - t0 > 50) {
    await new Promise((r) => setTimeout(r, 1500));
    if (totalRunningProcs() > 0) {
      return waitForProcessesExit({ onTick, timeoutMs: timeoutMs ? Math.max(5000, timeoutMs - (Date.now() - t0)) : 0, shouldCancel });
    }
  }
}

export function runCliCheck({ preview = false } = {}) {
  const res = runAutoCompatCheck({ preview });
  console.log(JSON.stringify(res, null, 2));
  process.exit(res.notFound ? 1 : 0);
}

export function startInteractive(opts = {}) {
  const preview = Boolean(opts.preview ?? process.argv.includes('--preview'));
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    console.error('请在交互式终端（CMD / Windows Terminal）中运行。');
    process.exit(1);
  }

  const state = createInitialState(runAutoCompatCheck({ preview }), { preview });
  let timer = null;
  let cleaned = false;
  let execCancelled = false;

  const stopTimer = () => {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  };

  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    execCancelled = true;
    stopTimer();
    try {
      if (process.stdin.isTTY) process.stdin.setRawMode(false);
    } catch {}
    process.stdin.pause();
    process.stdout.write('\x1b[?25h\x1b[?1049l');
  };

  const render = () => {
    if (cleaned) return;
    const body = renderScreen(state, {
      cols: process.stdout.columns || 96,
      rows: process.stdout.rows || 28,
    });
    const frame = '\x1b[H' + body.split('\n').map((l) => `${l}\x1b[K`).join('\n') + '\x1b[J';
    process.stdout.write(frame);
  };

  const finishPreviewExecution = () => {
    stopTimer();
    for (const s of state.execSteps) s.status = 'done';
    state.execCompleted = true;
    render();
  };

  const runRealExecution = async () => {
    const selectedIds = getSelectedPlugins(state).map((p) => p.id);
    const needsRestart = requiresRestart(state);
    const isRestoreAll = selectedIds.length === 0;
    const yieldPaint = () => new Promise((r) => setImmediate(r));

    timer = setInterval(() => {
      state.execTick += 1;
      render();
    }, 125);

    let activeStepIdx = 0;
    try {
      // Step 0: 兼容性预检（失败则直接中止，绝不关闭客户端）
      state.execSteps[0].status = 'running';
      render();
      await yieldPaint();
      await withCapturedConsole(async () => {
        if (isRestoreAll) {
          await restoreCleanOriginal({ dryRun: true });
        } else {
          runPreflight({ selected: selectedIds, skipLint: true });
          await applyCombinedPatch({ selected: selectedIds, dryRun: true });
        }
      });
      if (execCancelled) return;
      state.execSteps[0].status = 'done';

      if (!needsRestart) {
        // 免重启（仅 compact-retitle）
        activeStepIdx = 1;
        state.execSteps[1].status = 'running';
        render();
        await yieldPaint();
        await withCapturedConsole(async () => {
          await applyCombinedPatch({ selected: selectedIds, dryRun: false });
        });
        if (execCancelled) return;
        state.execSteps[1].status = 'done';
        state.execDoneMessage = '完成（已即时生效，无需重启）';
      } else {
        // Step 1: 关闭 Antigravity（自动关闭或等待手动关闭）
        activeStepIdx = 1;
        state.execSteps[1].status = 'running';
        render();
        await yieldPaint();

        if (state.closeStrategy === 'kill') {
          if (totalRunningProcs() > 0) {
            killAntigravityProcesses();
            await waitForProcessesExit({
              timeoutMs: 30000,
              shouldCancel: () => execCancelled,
              onTick: (cnt) => {
                if (cnt > 0) state.execSteps[1].label = `关闭 Antigravity（等待 ${cnt} 个进程退出）`;
                render();
              },
            });
          }
          state.execSteps[1].label = '关闭 Antigravity';
        } else {
          await waitForProcessesExit({
            timeoutMs: 0,
            shouldCancel: () => execCancelled,
            onTick: (cnt) => {
              state.execSteps[1].label = cnt > 0
                ? `等待手动关闭 Antigravity（剩余 ${cnt} 个进程）`
                : '等待手动关闭 Antigravity';
              render();
            },
          });
        }
        if (execCancelled) return;
        state.execSteps[1].status = 'done';

        // Step 2: 写入补丁或还原并重开客户端
        activeStepIdx = 2;
        state.execSteps[2].status = 'running';
        render();
        await yieldPaint();
        await withCapturedConsole(async () => {
          if (isRestoreAll) {
            await restoreCleanOriginal({ dryRun: false });
          } else {
            await applyCombinedPatch({ selected: selectedIds, dryRun: false });
          }
          if (fs.existsSync(EXE)) relaunch(EXE);
        });
        if (execCancelled) return;
        state.execSteps[2].status = 'done';
        state.execDoneMessage = '完成（已重新打开 Antigravity）';
      }

      stopTimer();
      state.execCompleted = true;
      render();
    } catch (err) {
      if (execCancelled) return;
      stopTimer();
      if (state.execSteps[activeStepIdx]) state.execSteps[activeStepIdx].status = 'failed';
      state.execError = err?.message || String(err);
      appendTuiLog([`执行失败: ${err?.stack || state.execError}`]);
      render();
    }
  };

  const beginExecution = () => {
    execCancelled = false;
    state.execSteps = buildPlanSteps(state);
    state.execTick = 0;
    state.execCompleted = false;
    state.execError = '';
    state.execDoneMessage = '';
    state.step = 'execute';

    if (!state.preview) {
      void runRealExecution();
      return;
    }

    if (state.execSteps.length > 0) state.execSteps[0].status = 'running';
    render();
    let currentIdx = 0;
    let subTicks = 0;
    timer = setInterval(() => {
      state.execTick += 1;
      subTicks += 1;
      if (subTicks >= 4) {
        subTicks = 0;
        if (currentIdx < state.execSteps.length) {
          state.execSteps[currentIdx].status = 'done';
          currentIdx += 1;
          if (currentIdx < state.execSteps.length) {
            state.execSteps[currentIdx].status = 'running';
          } else {
            finishPreviewExecution();
            return;
          }
        }
      }
      render();
    }, 125);
  };

  const resetFromCompat = () => {
    const fresh = createInitialState(runAutoCompatCheck({ preview: state.preview }), { preview: state.preview });
    Object.assign(state, fresh);
  };

  const exitNormally = () => {
    cleanup();
    process.exit(0);
  };

  process.on('SIGINT', exitNormally);
  process.on('SIGTERM', exitNormally);
  process.on('uncaughtException', (err) => {
    cleanup();
    console.error(err);
    process.exit(1);
  });

  process.stdout.write('\x1b[?1049h\x1b[?25l');
  readline.emitKeypressEvents(process.stdin);
  process.stdin.setRawMode(true);
  process.stdin.resume();
  process.stdout.on('resize', render);

  process.stdin.on('keypress', (str, key = {}) => {
    if (key.ctrl && key.name === 'c') {
      exitNormally();
      return;
    }

    const name = key.name || '';
    const ch = (str || '').toLowerCase();

    if (ch === 'q') {
      exitNormally();
      return;
    }

    if (state.step === 'select' && state.compat.notFound) {
      if (name === 'return' || name === 'enter' || name === 'escape') {
        exitNormally();
      }
      return;
    }

    if (state.step === 'select') {
      if (name === 'up' || ch === 'k') {
        state.cursorIndex = (state.cursorIndex - 1 + PLUGINS.length) % PLUGINS.length;
        render();
      } else if (name === 'down' || ch === 'j') {
        state.cursorIndex = (state.cursorIndex + 1) % PLUGINS.length;
        render();
      } else if (name === 'space') {
        const id = PLUGINS[state.cursorIndex].id;
        if (state.selected.has(id)) state.selected.delete(id);
        else state.selected.add(id);
        render();
      } else if (ch >= '1' && ch <= '9') {
        const idx = Number(ch) - 1;
        if (idx < PLUGINS.length) {
          state.cursorIndex = idx;
          const id = PLUGINS[idx].id;
          if (state.selected.has(id)) state.selected.delete(id);
          else state.selected.add(id);
          render();
        }
      } else if (ch === 'a') {
        if (state.selected.size === PLUGINS.length) {
          state.selected.clear();
        } else {
          for (const p of PLUGINS) state.selected.add(p.id);
        }
        render();
      } else if (ch === 'i') {
        const next = new Set();
        for (const p of PLUGINS) {
          if (!state.selected.has(p.id)) next.add(p.id);
        }
        state.selected = next;
        render();
      } else if (name === 'return' || name === 'enter') {
        state.step = 'confirm';
        render();
      } else if (name === 'escape') {
        exitNormally();
      }
      return;
    }

    if (state.step === 'confirm') {
      const needsRestart = requiresRestart(state);
      if (needsRestart && (name === 'up' || ch === 'k')) {
        state.strategyIndex = (state.strategyIndex - 1 + CLOSE_STRATEGIES.length) % CLOSE_STRATEGIES.length;
        state.closeStrategy = CLOSE_STRATEGIES[state.strategyIndex].id;
        render();
      } else if (needsRestart && (name === 'down' || ch === 'j' || name === 'space')) {
        state.strategyIndex = (state.strategyIndex + 1) % CLOSE_STRATEGIES.length;
        state.closeStrategy = CLOSE_STRATEGIES[state.strategyIndex].id;
        render();
      } else if (name === 'return' || name === 'enter') {
        beginExecution();
      } else if (name === 'escape' || name === 'backspace') {
        state.step = 'select';
        render();
      }
      return;
    }

    if (state.step === 'execute') {
      if (!state.execCompleted && !state.execError) {
        if (state.preview && (name === 'return' || name === 'enter' || name === 'space')) {
          finishPreviewExecution();
        }
      } else {
        if (ch === 'r') {
          if (!state.execError) {
            resetFromCompat();
          } else {
            state.execError = '';
            state.step = 'select';
          }
          render();
        } else if (name === 'return' || name === 'enter') {
          exitNormally();
        }
      }
    }
  });

  render();
}

function isEntry() {
  if (!process.argv[1]) return false;
  try {
    const a = fs.realpathSync(process.argv[1]);
    const b = fs.realpathSync(fileURLToPath(import.meta.url));
    return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
  } catch {
    return path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
  }
}

if (isEntry()) {
  if (process.argv.includes('--check')) {
    runCliCheck({ preview: process.argv.includes('--preview') });
  } else {
    startInteractive({ preview: process.argv.includes('--preview') });
  }
}
