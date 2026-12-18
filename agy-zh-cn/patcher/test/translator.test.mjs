// translator.js 运行时行为测试（jsdom）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

import vm from 'node:vm';

const here = path.dirname(fileURLToPath(import.meta.url));
const SRC = fs.readFileSync(path.join(here, '..', 'translator.js'), 'utf8');
const SIDECAR_MAIN_SRC = fs.readFileSync(path.join(here, '..', 'sidecar-main.js'), 'utf8');

const DICT = {
  meta: {},
  exact: {
    Settings: '设置', Delete: '删除', 'Background Tasks': '后台任务', 'Search conversations': '搜索对话',
    'Close panel': '关闭面板', 'Send message': '发送消息', 'Agent Manager': 'Agent 管理器', Untouched: null,
  },
  patterns: {
    '{0} files changed': '已更改 {0} 个文件',
    'Delete {0}': '删除 {0}',
    'Delete {0} files': '删除 {0} 个文件',
    'Running {0} tasks': '正在运行 {0} 个任务',
    '{0} of {1}': '第 {0} 个，共 {1} 个',
  },
};

const flush = () => new Promise((r) => setImmediate(r));
async function setup(html, dict = DICT) {
  const dom = new JSDOM(`<!doctype html><html><head><title>Settings</title></head><body>${html}</body></html>`, { runScripts: 'outside-only' });
  const code = SRC.replace('/*__AGY_ZH_DICT__*/{}', () => JSON.stringify(dict));
  dom.window.eval(code);
  // jsdom 里脚本执行时 readyState 还是 loading，与 Electron preload 相同，等 DOMContentLoaded
  if (dom.window.document.readyState === 'loading') await new Promise((r) => dom.window.document.addEventListener('DOMContentLoaded', r, { once: true }));
  return { dom, win: dom.window, doc: dom.window.document, api: dom.window.__AGY_ZH__ };
}

test('exact：整段匹配、保留首尾空白、大小写敏感、null 不翻译', async () => {
  const { doc } = await setup('<button id="a">Settings</button><p id="b">  Background Tasks \n</p><i id="c">settings</i><i id="d">Untouched</i><i id="e">Settings page</i>');
  assert.equal(doc.getElementById('a').textContent, '设置');
  assert.equal(doc.getElementById('b').textContent, '  后台任务 \n');
  assert.equal(doc.getElementById('c').textContent, 'settings');
  assert.equal(doc.getElementById('d').textContent, 'Untouched');
  assert.equal(doc.getElementById('e').textContent, 'Settings page');
});

test('patterns：占位符回填、递归翻译一层、更具体的模式优先', async () => {
  const { doc, api } = await setup('<p id="a">12 files changed</p><p id="b">Delete Settings</p><p id="c">Delete 3 files</p><p id="d">Delete foo.txt</p><p id="e">2 of 5</p>');
  assert.equal(doc.getElementById('a').textContent, '已更改 12 个文件');
  assert.equal(doc.getElementById('b').textContent, '删除 设置');
  assert.equal(doc.getElementById('c').textContent, '删除 3 个文件');
  assert.equal(doc.getElementById('d').textContent, '删除 foo.txt');
  assert.equal(doc.getElementById('e').textContent, '第 2 个，共 5 个');
  assert.equal(api.tr('nothing here'), null);
});

function groupSpan(doc, parts) {
  const span = doc.createElement('span');
  for (const p of parts) span.appendChild(doc.createTextNode(p));
  return span;
}

test('group：多个相邻文本节点拼接后匹配，译文写入第一个节点，其余置空', async () => {
  const { doc } = await setup('<div id="root"></div>');
  const span = groupSpan(doc, ['Running ', '3', ' tasks']);
  doc.getElementById('root').appendChild(span);
  await flush();
  assert.equal(span.textContent, '正在运行 3 个任务');
  assert.equal(span.childNodes[0].data, '正在运行 3 个任务');
  assert.equal(span.childNodes[1].data, '');
  assert.equal(span.childNodes[2].data, '');
});

test('group：React 改写某个节点后重新拼接翻译，不出现中英混杂', async () => {
  const { doc } = await setup('<div id="root"></div>');
  const span = groupSpan(doc, ['Running ', '3', ' tasks']);
  doc.getElementById('root').appendChild(span);
  await flush();
  // React 只会改值发生变化的那个文本节点
  span.childNodes[1].data = '5';
  await flush();
  assert.equal(span.textContent, '正在运行 5 个任务');
  // 改成不在词典里的句子：应完整恢复英文，而不是半中半英
  span.childNodes[0].data = 'Stopped ';
  await flush();
  assert.equal(span.textContent, 'Stopped 5 tasks');
  // 再改回来，又能整句翻译
  span.childNodes[0].data = 'Running ';
  span.childNodes[1].data = '7';
  await flush();
  assert.equal(span.textContent, '正在运行 7 个任务');
});

test('增量：新增节点、文本改写、单文本节点替换都会翻译', async () => {
  const { doc } = await setup('<div id="root"><b id="x">Settings</b></div>');
  const root = doc.getElementById('root');
  const div = doc.createElement('div');
  div.innerHTML = '<ul><li>Delete</li><li><a title="Close panel">Background Tasks</a></li></ul>';
  root.appendChild(div);
  await flush();
  assert.equal(div.querySelectorAll('li')[0].textContent, '删除');
  assert.equal(div.querySelector('a').textContent, '后台任务');
  assert.equal(div.querySelector('a').getAttribute('title'), '关闭面板');
  const x = doc.getElementById('x');
  x.firstChild.data = 'Delete';           // React 的 commitTextUpdate
  await flush();
  assert.equal(x.textContent, '删除');
  x.textContent = '4 files changed';     // React 的 setTextContent
  await flush();
  assert.equal(x.textContent, '已更改 4 个文件');
});

test('跳过区域：代码、编辑器、终端、可编辑区、Markdown、用户消息、手动标记', async () => {
  const skipHtml = [
    '<pre>Settings</pre>', '<code>Settings</code>', '<textarea placeholder="Send message">Settings</textarea>',
    '<div contenteditable="true" aria-label="Send message"><p>Settings</p></div>', '<div class="monaco-editor"><span>Settings</span></div>',
    '<div class="xterm"><span>Settings</span></div>', '<div data-agy-zh-skip><span>Settings</span></div>',
    '<div data-markdown-root=""><p>Settings</p><p><span>Delete</span></p></div>',
    '<div class="agy-user-bubble"><span>Settings</span></div>', '<div data-testid="user-message-bubble"><span>Settings</span></div>',
    '<div data-testid="live-agent-turn"><span>Settings</span></div>',
  ].join('');
  const { doc } = await setup(`<div id="root">${skipHtml}<input type="text" value="Settings" placeholder="Search conversations"><span id="ok">Settings</span></div>`);
  const root = doc.getElementById('root');
  assert.equal(doc.getElementById('ok').textContent, '设置');
  assert.equal(doc.querySelector('pre').textContent, 'Settings');
  assert.equal(doc.querySelector('code').textContent, 'Settings');
  assert.equal(doc.querySelector('textarea').value, 'Settings');
  assert.equal(doc.querySelector('textarea').getAttribute('placeholder'), '发送消息'); // 输入框本身的提示文字照常翻译
  assert.equal(doc.querySelector('[contenteditable] p').textContent, 'Settings');
  assert.equal(doc.querySelector('[contenteditable]').getAttribute('aria-label'), '发送消息');
  assert.equal(doc.querySelector('input').value, 'Settings');
  assert.equal(doc.querySelector('input').getAttribute('placeholder'), '搜索对话');
  for (const sel of ['.monaco-editor span', '.xterm span', '[data-agy-zh-skip] span', '[data-markdown-root] p',
    '.agy-user-bubble span', '[data-testid="user-message-bubble"] span', '[data-testid="live-agent-turn"] span']) {
    assert.equal(doc.querySelector(sel).textContent, 'Settings', sel);
  }
  // 动态插入到跳过区域里的内容也不翻译
  const md = doc.querySelector('[data-markdown-root]');
  const p = doc.createElement('p'); p.textContent = 'Delete'; md.appendChild(p);
  md.querySelector('span').firstChild.data = 'Settings';
  doc.querySelector('pre').firstChild.data = 'Delete';
  await flush();
  assert.equal(p.textContent, 'Delete');
  assert.equal(md.querySelector('span').textContent, 'Settings');
  assert.equal(doc.querySelector('pre').textContent, 'Delete');
  assert.ok(root);
});

test('属性：title / placeholder / aria-label，React 改写属性后重新翻译', async () => {
  const { doc } = await setup('<button id="b" title="Delete" aria-label="Close panel" data-x="Settings">x</button><input id="i" placeholder="Search conversations">');
  const b = doc.getElementById('b');
  assert.equal(b.getAttribute('title'), '删除');
  assert.equal(b.getAttribute('aria-label'), '关闭面板');
  assert.equal(b.getAttribute('data-x'), 'Settings');
  assert.equal(doc.getElementById('i').getAttribute('placeholder'), '搜索对话');
  b.setAttribute('title', '3 files changed');
  await flush();
  assert.equal(b.getAttribute('title'), '已更改 3 个文件');
  b.setAttribute('title', 'Custom label');
  await flush();
  assert.equal(b.getAttribute('title'), 'Custom label');
});

test('死循环防护：翻译后不再产生变更；与其他脚本来回改写时会熔断', async () => {
  const { win, doc, api } = await setup('<div id="root"><span id="s">Settings</span><span id="g"></span></div>');
  const g = doc.getElementById('g');
  g.append(doc.createTextNode('Running '), doc.createTextNode('2'), doc.createTextNode(' tasks'));
  await flush(); await flush();
  // 稳定后再观察一段时间，不应再有任何写入
  let records = 0;
  const watch = new win.MutationObserver((l) => { records += l.length; });
  watch.observe(doc.documentElement, { subtree: true, childList: true, characterData: true, attributes: true });
  const w0 = api.stats.writes;
  for (let i = 0; i < 5; i++) await flush();
  assert.equal(records, 0);
  assert.equal(api.stats.writes, w0);
  watch.disconnect();

  // 一个“敌对”脚本：每次看到中文就改回英文
  const s = doc.getElementById('s');
  const hostile = new win.MutationObserver(() => { if (s.firstChild.data !== 'Settings') s.firstChild.data = 'Settings'; });
  hostile.observe(s, { subtree: true, characterData: true });
  s.firstChild.data = 'Delete';
  for (let i = 0; i < 200; i++) await flush();
  hostile.disconnect();
  assert.ok(api.stats.frozen >= 1, '应触发熔断');
  const w1 = api.stats.writes;
  for (let i = 0; i < 20; i++) await flush();
  assert.equal(api.stats.writes, w1, '熔断后不再写入');
});

test('document.title：初始标题与后续修改都翻译', async () => {
  const { doc } = await setup('<p>x</p>');
  assert.equal(doc.title, '设置');
  doc.title = 'Delete';
  await flush();
  assert.equal(doc.title, '删除');
  doc.title = '9 files changed';
  await flush();
  assert.equal(doc.title, '已更改 9 个文件');
});

test('未注入词典时脚本原样运行不报错、不做任何事', async () => {
  const dom = new JSDOM('<!doctype html><body><p id="a">Settings</p></body>', { runScripts: 'outside-only' });
  dom.window.eval(SRC);
  assert.equal(dom.window.document.getElementById('a').textContent, 'Settings');
  assert.equal(dom.window.__AGY_ZH__, undefined);
});

test('性能：大词典 + 数千节点的首屏遍历', async () => {
  const exact = {}, patterns = {};
  for (let i = 0; i < 3000; i++) exact[`Menu item number ${i}`] = `菜单项 ${i}`;
  for (let i = 0; i < 800; i++) patterns[`Option ${i} has {0} values`] = `选项 ${i} 有 {0} 个值`;
  Object.assign(exact, DICT.exact); Object.assign(patterns, DICT.patterns);
  const rows = [];
  for (let i = 0; i < 1500; i++) {
    rows.push(`<div class="row" title="Delete"><span>Menu item number ${i}</span><span>Option ${i % 800} has ${i} values</span><span>user text ${i} that does not match</span><span>Running <!-- -->${i}<!-- --> tasks</span></div>`);
  }
  const { doc, api } = await setup(`<div id="root">${rows.join('')}</div>`, { meta: {}, exact, patterns });
  const ms = api.stats.lastScanMs;
  console.log(`  首屏遍历 ${doc.querySelectorAll('span').length} 个元素用时 ${ms.toFixed(1)} ms（jsdom，远慢于 Chromium）`);
  assert.equal(doc.querySelector('.row span').textContent, '菜单项 0');
  assert.equal(doc.querySelectorAll('.row span')[1].textContent, '选项 0 有 0 个值');
  assert.equal(doc.querySelectorAll('.row span')[3].textContent, '正在运行 0 个任务'); // 夹着注释节点的分组
  assert.equal(doc.querySelector('.row').getAttribute('title'), '删除');
  assert.ok(ms < 1500, `遍历耗时 ${ms} ms`);
  // 再扫一遍（全部命中缓存与 written 记录），应更快
  api.scan(doc.getElementById('root'));
  console.log(`  二次遍历用时 ${api.stats.lastScanMs.toFixed(1)} ms`);
});

test('单复数后缀 {n}：译文省略时单数、复数都能匹配同一条 pattern', async () => {
  const dict = {
    meta: {},
    exact: {},
    patterns: {
      '{0} tool{1} enabled': '已启用 {0} 个 Tool',
      'Push {0} commit{1} to {2}': '将 {0} 个 Commit 推送到 {2}',
      'Show all subagent{0}': '显示全部子 Agent',
      'Review {0} comment{1}': '审查 {0} 条评论{1}', // 译文用到了 {1}：按普通占位符处理
    },
  };
  const { doc, api } = await setup('<p id="a">1 tool enabled</p><p id="b">3 tools enabled</p><p id="c"></p>', dict);
  assert.equal(doc.getElementById('a').textContent, '已启用 1 个 Tool');
  assert.equal(doc.getElementById('b').textContent, '已启用 3 个 Tool');
  assert.equal(api.tr('Push 1 commit to origin/main'), '将 1 个 Commit 推送到 origin/main');
  assert.equal(api.tr('Push 12 commits to origin'), '将 12 个 Commit 推送到 origin');
  assert.equal(api.tr('Show all subagent'), '显示全部子 Agent');
  assert.equal(api.tr('Show all subagents'), '显示全部子 Agent');
  assert.equal(api.tr('3 toolsXenabled'), null);
  assert.equal(api.tr('3 toolbox enabled'), null);           // 后缀只允许 s/es/ies，不会误吞
  assert.equal(api.tr('Review 2 comments!'), '审查 2 条评论s!');
  // React 分组渲染：createElement("p", null, n, " tool", n === 1 ? "" : "s", " enabled")
  const c = doc.getElementById('c');
  c.append(doc.createTextNode('2'), doc.createTextNode(' tool'), doc.createTextNode('s'), doc.createTextNode(' enabled'));
  await flush();
  assert.equal(c.textContent, '已启用 2 个 Tool');
  c.childNodes[0].data = '1'; c.childNodes[2].data = '';
  await flush();
  assert.equal(c.textContent, '已启用 1 个 Tool');
});

test('Toast 与 NUX 卡片内的 [data-markdown-root] 豁免翻译，内部代码仍跳过，普通聊天正文继续跳过', async () => {
  const dict = {
    meta: {},
    exact: {
      Settings: '设置',
      Delete: '删除',
      'Send message': '发送消息',
      'Search conversations': '搜索对话',
      'View archived in the sidebar (': '在侧边栏（',
      'menu).': '菜单）中查看已归档内容。',
      'Introducing Gemini 4 Neon': '推出 Gemini 4 Neon',
      'Our best balance of intelligence, cost, and latency. Get building today with Neon.': '智能、成本与延迟的最佳平衡。立即使用 Neon 开始构建。',
    },
    patterns: {
      '{0} of {1}': '{0} / {1}',
    },
  };
  const html = [
    '<div data-testid="toast-notification"><div data-markdown-root="">',
    '<p id="toast-msg">View archived in the sidebar (<svg aria-hidden="true"></svg> menu).</p>',
    '<code id="toast-code">Settings</code><pre id="toast-pre">Delete</pre><kbd id="toast-kbd">Settings</kbd>',
    '<textarea id="toast-ta" placeholder="Send message">Settings</textarea>',
    '<input id="toast-in" placeholder="Search conversations" value="Settings">',
    '<div id="toast-ce" contenteditable="true" aria-label="Send message"><p>Settings</p></div>',
    '</div></div>',
    '<div data-testid="nux-card"><div data-markdown-root="">',
    '<h3 id="nux-title">Introducing Gemini 4 Neon</h3>',
    '<p id="nux-body">Our best balance of intelligence, cost, and latency. Get building today with Neon.</p>',
    '<code id="nux-code">Settings</code>',
    '</div></div>',
    '<div id="chat-md" data-markdown-root=""><p id="chat-p">Settings</p><p id="chat-neon">Our best balance of intelligence, cost, and latency. Get building today with Neon.</p></div>',
  ].join('');

  const { doc, api } = await setup(html, dict);
  // Toast 内拆分文本节点（中间夹 <svg>）被正确翻译，保留前导空格
  const toastMsg = doc.getElementById('toast-msg');
  assert.equal(toastMsg.childNodes[0].data, '在侧边栏（');
  assert.equal(toastMsg.childNodes[1].tagName.toLowerCase(), 'svg');
  assert.equal(toastMsg.childNodes[2].data, ' 菜单）中查看已归档内容。');
  // Toast 内的代码与输入内容依然严格跳过，输入框属性正常翻译
  assert.equal(doc.getElementById('toast-code').textContent, 'Settings');
  assert.equal(doc.getElementById('toast-pre').textContent, 'Delete');
  assert.equal(doc.getElementById('toast-kbd').textContent, 'Settings');
  assert.equal(doc.getElementById('toast-ta').value, 'Settings');
  assert.equal(doc.getElementById('toast-ta').getAttribute('placeholder'), '发送消息');
  assert.equal(doc.getElementById('toast-in').value, 'Settings');
  assert.equal(doc.getElementById('toast-in').getAttribute('placeholder'), '搜索对话');
  assert.equal(doc.getElementById('toast-ce').querySelector('p').textContent, 'Settings');
  assert.equal(doc.getElementById('toast-ce').getAttribute('aria-label'), '发送消息');
  // NUX 卡片内 Markdown 正文被正确翻译，且内部 code 跳过
  assert.equal(doc.getElementById('nux-title').textContent, '推出 Gemini 4 Neon');
  assert.equal(doc.getElementById('nux-body').textContent, '智能、成本与延迟的最佳平衡。立即使用 Neon 开始构建。');
  assert.equal(doc.getElementById('nux-code').textContent, 'Settings');
  // 普通聊天正文 [data-markdown-root] 依然 100% 跳过
  assert.equal(doc.getElementById('chat-p').textContent, 'Settings');
  assert.equal(doc.getElementById('chat-neon').textContent, 'Our best balance of intelligence, cost, and latency. Get building today with Neon.');

  // 动态插入与更新：Toast/NUX 放行、其内部 code 跳过、普通聊天 Markdown 跳过
  const dynNux = doc.createElement('p');
  dynNux.textContent = 'Delete';
  doc.querySelector('[data-testid="nux-card"] [data-markdown-root]').appendChild(dynNux);
  const dynCodeSpan = doc.createElement('span');
  dynCodeSpan.textContent = 'Delete';
  doc.getElementById('toast-code').appendChild(dynCodeSpan);
  const dynChat = doc.createElement('p');
  dynChat.textContent = 'Delete';
  doc.getElementById('chat-md').appendChild(dynChat);
  await flush();
  assert.equal(dynNux.textContent, '删除');
  assert.equal(dynCodeSpan.textContent, 'Delete');
  assert.equal(dynChat.textContent, 'Delete');
  // 手动 scan 普通聊天内部元素同样跳过
  api.scan(doc.getElementById('chat-p'));
  assert.equal(doc.getElementById('chat-p').textContent, 'Settings');
});

test('Electron IPC 拦截：window:show-context-menu 与 notification:send', async () => {
  const dict = {
    meta: {},
    exact: {
      Rename: '重命名',
      Archive: '归档',
      Delete: '删除',
      'More Actions': '更多操作',
      'Pin conversation': '置顶对话',
      'Dangerous action': '危险操作',
      'Secondary hint': '辅助说明',
      'Task completed': '任务已完成',
      'Agent finished running': 'Agent 已完成运行',
    },
    patterns: {
      'Delete {0}': '删除 {0}',
    },
  };
  const { api } = await setup('<p>x</p>', dict);

  const calls = [];
  const mockIpc = {
    invoke(channel, payload, extra) {
      calls.push({ channel, payload, extra });
      return Promise.resolve('ok');
    },
  };
  assert.equal(api.installIpcHook(mockIpc), true);
  // 重复安装保持幂等，不重复包装
  const wrappedFn = mockIpc.invoke;
  assert.equal(api.installIpcHook(mockIpc), true);
  assert.equal(mockIpc.invoke, wrappedFn);

  const origMenu = [
    { id: 'rename', type: 'normal', label: 'Rename', accelerator: 'F2', checked: false, disabled: false },
    { type: 'separator' },
    {
      id: 'more',
      label: 'More Actions',
      sublabel: 'Secondary hint',
      toolTip: 'Dangerous action',
      submenu: [
        { id: 'pin', label: 'Pin conversation', checked: true },
        { id: 'del', label: 'Delete foo.txt', disabled: true },
        { id: 'unmatched', label: 'Export Raw Trace' },
      ],
    },
    {
      id: 'nested-items',
      label: 'Archive',
      items: [{ id: 'sub-del', label: 'Delete' }],
    },
  ];
  const res = await mockIpc.invoke('window:show-context-menu', origMenu, { x: 10 });
  assert.equal(res, 'ok');
  assert.equal(calls.length, 1);
  const sentMenu = calls[0].payload;
  assert.deepEqual(calls[0].extra, { x: 10 });
  // 不修改调用方原对象
  assert.equal(origMenu[0].label, 'Rename');
  assert.equal(origMenu[2].submenu[0].label, 'Pin conversation');
  // 翻译结果与元数据保留
  assert.equal(sentMenu[0].label, '重命名');
  assert.equal(sentMenu[0].id, 'rename');
  assert.equal(sentMenu[0].type, 'normal');
  assert.equal(sentMenu[0].accelerator, 'F2');
  assert.equal(sentMenu[0].checked, false);
  assert.equal(sentMenu[0].disabled, false);
  assert.deepEqual({ ...sentMenu[1] }, { type: 'separator' });
  assert.equal(sentMenu[2].label, '更多操作');
  assert.equal(sentMenu[2].sublabel, '辅助说明');
  assert.equal(sentMenu[2].toolTip, '危险操作');
  assert.equal(sentMenu[2].submenu[0].label, '置顶对话');
  assert.equal(sentMenu[2].submenu[0].checked, true);
  assert.equal(sentMenu[2].submenu[1].label, '删除 foo.txt');
  assert.equal(sentMenu[2].submenu[1].disabled, true);
  assert.equal(sentMenu[2].submenu[2].label, 'Export Raw Trace');
  assert.equal(sentMenu[3].label, '归档');
  assert.equal(sentMenu[3].items[0].label, '删除');
  // 未命中 label 录入 misses 漏译池
  assert.ok(api.misses.has('Export Raw Trace'));

  // notification:send 拦截与浅克隆
  const origNote = { title: 'Task completed', body: 'Agent finished running', silent: true, tag: 't1' };
  await mockIpc.invoke('notification:send', origNote);
  assert.equal(origNote.title, 'Task completed');
  assert.equal(calls[1].payload.title, '任务已完成');
  assert.equal(calls[1].payload.body, 'Agent 已完成运行');
  assert.equal(calls[1].payload.silent, true);
  assert.equal(calls[1].payload.tag, 't1');

  // 非目标频道原样透传
  const other = { label: 'Rename' };
  await mockIpc.invoke('other:channel', other);
  assert.equal(calls[2].payload, other);

  // 只读 invoke 属性（getter-only / writable:false）通过 Object.defineProperty 挂载成功
  const roCalls = [];
  const roIpc = {};
  Object.defineProperty(roIpc, 'invoke', {
    value: (ch, arg) => { roCalls.push({ ch, arg }); return Promise.resolve(1); },
    writable: false,
    configurable: true,
  });
  assert.equal(api.installIpcHook(roIpc), true);
  await roIpc.invoke('window:show-context-menu', [{ id: 'a', label: 'Rename' }]);
  assert.equal(roCalls[0].arg[0].label, '重命名');
});

test('Electron preload 环境：在 DOMContentLoaded 之前自动检测 electron_1.ipcRenderer 并挂载', async () => {
  const dom = new JSDOM('<!doctype html><html><body><p>Settings</p></body></html>', { runScripts: 'outside-only' });
  const code = SRC.replace('/*__AGY_ZH_DICT__*/{}', () => JSON.stringify(DICT));
  const captured = [];
  dom.window.__MOCK_CAPTURED__ = captured;
  dom.window.eval(`
    const electron_1 = {
      ipcRenderer: {
        invoke(ch, arg) { window.__MOCK_CAPTURED__.push({ ch, arg }); return Promise.resolve(true); }
      }
    };
    ${code}
    // 紧接脚本执行（无需等 DOMContentLoaded）立刻调用 IPC，应已被拦截翻译
    electron_1.ipcRenderer.invoke('window:show-context-menu', [{ id: 's', label: 'Settings' }]);
  `);
  assert.equal(captured.length, 1);
  assert.equal(captured[0].arg[0].label, '设置');
});

test('过宽 pattern 保护：{0} of {1}、Turn {0} 及计数/短前缀模板不误伤普通英文句子', async () => {
  const dict = {
    meta: {},
    exact: {},
    patterns: {
      '{0} of {1}': '{0} / {1}',
      'Turn {0}': '第 {0} 轮',
      '{0} on': '已开启 {0} 个',
      '{0} result{1}': '{0} 条结果',
      '{0} selected': '已选择 {0} 项',
      'Up {0}': '已运行 {0}',
      'On {0}': '位于 {0}',
      '{0}, from {1}': '{0}，来自 {1}',
      'in {0}': '在 {0} 中',
      'for {0}': '针对 {0}',
      'Available for {0} project': '适用于 {0} 项目',
    },
  };
  const { api } = await setup('<p>x</p>', dict);

  // {0} of {1}：数字、计数上限、时长正常翻译，普通英文长句绝不误伤
  assert.equal(api.tr('1 of 10'), '1 / 10');
  assert.equal(api.tr('3 of 100+'), '3 / 100+');
  assert.equal(api.tr('01:23 of 05:00'), '01:23 / 05:00');
  assert.equal(api.tr('Our best balance of intelligence, cost, and latency.'), null);
  assert.equal(api.tr('Our best balance of intelligence, cost, and latency. Get building today with Neon.'), null);

  // Turn {0}：轮次编号正常翻译，Turn on / Turn off 句子绝不误伤
  assert.equal(api.tr('Turn 3'), '第 3 轮');
  assert.equal(api.tr('Turn 3 / 10'), '第 3 / 10 轮');
  assert.equal(api.tr('Turn on notifications.'), null);
  assert.equal(api.tr('Turn on notifications to stay updated.'), null);
  assert.equal(api.tr('Turn off notifications.'), null);

  // 其他计数型、时长型、短前缀模板：正常短标签翻译，普通英文短语/句子不误伤
  assert.equal(api.tr('3 on'), '已开启 3 个');
  assert.equal(api.tr('forced on'), null);
  assert.equal(api.tr('5 results'), '5 条结果');
  assert.equal(api.tr('No results'), null);
  assert.equal(api.tr('4 selected'), '已选择 4 项');
  assert.equal(api.tr('No folder selected'), null);
  assert.equal(api.tr('Up 2h 30m'), '已运行 2h 30m');
  assert.equal(api.tr('Up <1m'), '已运行 <1m');
  assert.equal(api.tr('Up to 10 files can be attached.'), null);
  assert.equal(api.tr('On macOS'), '位于 macOS');
  assert.equal(api.tr('On November 30, 2026, GPT-OSS will be removed.'), null);
  assert.equal(api.tr('Python, from Marketplace'), 'Python，来自 Marketplace');
  assert.equal(api.tr('Import skills, from local folders or remote repos, to extend your agent.'), null);
  assert.equal(api.tr('in Browser'), '在 Browser 中');
  assert.equal(api.tr('in the top left.'), null);
  assert.equal(api.tr('for GitHub'), '针对 GitHub');
  assert.equal(api.tr('for more details, check the docs.'), null);
  // “项目”不是量词“项”，非数字项目名仍正常匹配
  assert.equal(api.tr('Available for MyApp project'), '适用于 MyApp 项目');
});

test('单单词无标点前缀模板（如 Connect / Install / Configure {0}）不误吞完整英文长句', async () => {
  const dict = {
    meta: {},
    exact: {},
    patterns: {
      'Connect {0}': '连接 {0}',
      'Configure {0}': '配置 {0}',
      'Install {0}': '安装 {0}',
      'Download {0}': '下载 {0}',
      'Deleted "{0}".': '已删除“{0}”。',
    },
  };
  const { api } = await setup('<p>x</p>', dict);
  assert.equal(api.tr('Connect GitHub'), '连接 GitHub');
  assert.equal(api.tr('Connect Google Drive'), '连接 Google Drive');
  assert.equal(api.tr('Configure Figma'), '配置 Figma');
  assert.equal(api.tr('Download report.pdf'), '下载 report.pdf');
  assert.equal(api.tr('Deleted "Fix auth, login, and retry logic in app.".'), '已删除“Fix auth, login, and retry logic in app.”。');
  assert.equal(api.tr('Connect to Google Workspace, including Docs, Sheets, Slides, Drive, Calendar, and Gmail.'), null);
  assert.equal(api.tr("Connect your agent to invideo's AI-native video editor."), null);
  assert.equal(api.tr('Install this plugin to deploy apps, sites, and backends.'), null);
  assert.equal(api.tr('Configure your database, storage, and auth in one place.'), null);
});

test('Swarm 面板保护与翻译：跳过 .msg-body、重入安全、正确翻译典型 Swarm 面板 UI', async () => {
  const swarmDict = {
    meta: {},
    exact: {
      Board: '留言板',
      Graph: '关系图',
      'Hide inactive': '隐藏非活跃',
      'From anyone': '来自所有人',
      'Who @mentions whom': '成员之间的 @提及关系',
      'Search posts': '搜索帖子',
    },
    patterns: {
      'Waiting on @{0}': '正在等待 @{0}',
    },
  };
  const html = [
    '<nav class="tabs"><button id="b1">Board</button><button id="b2">Graph</button></nav>',
    '<label><span>Hide inactive</span></label>',
    '<select><option id="opt">From anyone</option></select>',
    '<input id="inp" placeholder="Search posts" />',
    '<svg id="g" aria-label="Who @mentions whom"></svg>',
    '<div id="status">Waiting on @coordinator</div>',
    '<div class="msg-body md"><p>Board</p><span>Waiting on @coordinator</span></div>',
  ].join('');
  const { dom, doc, api } = await setup(html, swarmDict);
  assert.equal(doc.getElementById('b1').textContent, '留言板');
  assert.equal(doc.getElementById('b2').textContent, '关系图');
  assert.equal(doc.querySelector('label span').textContent, '隐藏非活跃');
  assert.equal(doc.getElementById('opt').textContent, '来自所有人');
  assert.equal(doc.getElementById('inp').getAttribute('placeholder'), '搜索帖子');
  assert.equal(doc.getElementById('g').getAttribute('aria-label'), '成员之间的 @提及关系');
  assert.equal(doc.getElementById('status').textContent, '正在等待 @coordinator');
  // 留言板正文 .msg-body 必须保持原样不翻译
  assert.equal(doc.querySelector('.msg-body p').textContent, 'Board');
  assert.equal(doc.querySelector('.msg-body span').textContent, 'Waiting on @coordinator');

  // 重入保护：同窗二次执行脚本不会覆盖 __AGY_ZH__ 或报错
  const code = SRC.replace('/*__AGY_ZH_DICT__*/{}', () => JSON.stringify(swarmDict));
  dom.window.eval(code);
  assert.equal(dom.window.__AGY_ZH__, api);
});

test('sidecar-main.js：仅向非主帧 plugin:// 子帧注入 preload 中的汉化块', async () => {
  const ctx = { console, Promise, WeakSet, Object, Array };
  ctx.globalThis = ctx;
  vm.runInNewContext(SIDECAR_MAIN_SRC, ctx);
  const api = ctx.__AGY_ZH_SIDECAR__;
  assert.ok(api && typeof api.installSidecarTranslator === 'function');

  const preloadCode = '"use strict";\n/*AGY-ZH-BEGIN*/\nconsole.log("zh");\n/*AGY-ZH-END*/\n';
  assert.equal(api.extractZhBlock(preloadCode, '/*AGY-ZH-BEGIN*/', '/*AGY-ZH-END*/'), '/*AGY-ZH-BEGIN*/\nconsole.log("zh");\n/*AGY-ZH-END*/');

  const appHandlers = {};
  const wcHandlers = {};
  const executed = [];
  const frames = new Map([
    ['1:10', { url: 'plugin://swarm-board/', isDestroyed: () => false, executeJavaScript: (code) => { executed.push({ id: '1:10', code }); return Promise.resolve(); } }],
    ['1:11', { url: 'https://example.com/', isDestroyed: () => false, executeJavaScript: (code) => { executed.push({ id: '1:11', code }); return Promise.resolve(); } }],
    ['1:12', { url: 'plugin://destroyed/', isDestroyed: () => true, executeJavaScript: (code) => { executed.push({ id: '1:12', code }); return Promise.resolve(); } }],
  ]);

  const fakeWc = {
    isDestroyed: () => false,
    on: (ev, fn) => { wcHandlers[ev] = fn; },
  };
  const ok = api.installSidecarTranslator({
    app: { on: (ev, fn) => { appHandlers[ev] = fn; } },
    webContents: { getAllWebContents: () => [fakeWc] },
    webFrameMain: { fromId: (p, r) => frames.get(`${p}:${r}`) || null },
    readPreload: () => preloadCode,
  });
  assert.equal(ok, true);
  assert.ok(typeof appHandlers['web-contents-created'] === 'function');
  assert.ok(typeof wcHandlers['did-frame-finish-load'] === 'function');

  // 1. 主帧忽略
  wcHandlers['did-frame-finish-load']({}, true, 1, 10);
  // 2. 非 plugin:// 子帧忽略
  wcHandlers['did-frame-finish-load']({}, false, 1, 11);
  // 3. 已销毁子帧忽略
  wcHandlers['did-frame-finish-load']({}, false, 1, 12);
  // 4. 合法 plugin:// 子帧注入
  wcHandlers['did-frame-finish-load']({}, false, 1, 10);

  assert.equal(executed.length, 1);
  assert.equal(executed[0].id, '1:10');
  assert.ok(executed[0].code.startsWith('/*AGY-ZH-BEGIN*/'));
  assert.ok(executed[0].code.endsWith('/*AGY-ZH-END*/'));
});

test('sidecar-main.js 原生壳运行时汉化：data:text/html 独立窗、Menu、Tray、dialog 与助记符', async () => {
  const ctx = { console, Promise, WeakSet, Object, Array, Map, RegExp, JSON };
  ctx.globalThis = ctx;
  vm.runInNewContext(SIDECAR_MAIN_SRC, ctx);
  const api = ctx.__AGY_ZH_SIDECAR__;

  // 1. 从真实 buildBlock 格式的 preload 中解析词典（含转义斜杠 \/）
  const shellDict = {
    meta: {},
    exact: {
      File: '文件',
      'New Window': '新建窗口',
      'Connect to WSL': '连接到 WSL',
      'No agents running': '暂无运行中的 Agent',
      'Deny & Stop': '拒绝并停止',
      Quit: '退出',
      'Confirm Quit': '确认退出',
      'Are you sure you want to quit?': '确定要退出吗？',
      'There may be agents or background tasks running.': '可能有 Agent 或后台任务正在运行。',
      Cancel: '取消',
      'Binary not found': '未找到可执行文件',
      'Check for Updates': '检查更新',
      'Open workspace': '打开工作区',
    },
    patterns: {
      '{0} agents running': '正在运行 {0} 个 Agent',
      'Sign-in page: {0}': '登录页面：{0}',
    },
  };
  const escapedJson = JSON.stringify(shellDict).replace(/\//g, '\\/');
  const fakePreload = `"use strict";\n/*AGY-ZH-BEGIN*/\n(function(){ var DICT = ${escapedJson};\n})();\n/*AGY-ZH-END*/\n`;
  const block = api.extractZhBlock(fakePreload, '/*AGY-ZH-BEGIN*/', '/*AGY-ZH-END*/');
  const parsedDict = api.extractDictFromBlock(block);
  assert.equal(parsedDict.exact.File, '文件');
  assert.equal(parsedDict.patterns['Sign-in page: {0}'], '登录页面：{0}');

  // 2. 模拟 Electron Menu / Tray / dialog 与 data:text/html 独立窗
  const builtTemplates = [];
  let appliedAppMenu = null;
  let trayMenu = null;
  let trayTip = '';
  let trayTitle = '';
  const dialogCalls = [];
  const executed = [];

  const Menu = {
    buildFromTemplate(tpl) {
      builtTemplates.push(tpl);
      return { items: tpl.map((x, idx) => ({ ...x, commandId: idx + 1, submenu: Array.isArray(x.submenu) ? Menu.buildFromTemplate(x.submenu) : x.submenu })) };
    },
    setApplicationMenu(menu) {
      appliedAppMenu = menu;
    },
  };
  function FakeTray() {}
  FakeTray.prototype.setContextMenu = function (m) { trayMenu = m; };
  FakeTray.prototype.setToolTip = function (s) { trayTip = s; };
  FakeTray.prototype.setTitle = function (s) { trayTitle = s; };
  const dialog = {
    showMessageBox(...args) { dialogCalls.push({ fn: 'showMessageBox', args }); return Promise.resolve({ response: 0 }); },
    showOpenDialog(...args) { dialogCalls.push({ fn: 'showOpenDialog', args }); return Promise.resolve({ canceled: true }); },
    showErrorBox(t, c) { dialogCalls.push({ fn: 'showErrorBox', args: [t, c] }); },
  };

  const wcHandlers = {};
  const frames = new Map([
    ['2:1', { url: 'data:text/html;charset=utf-8,<h1>Welcome</h1>', isDestroyed: () => false, executeJavaScript: (code) => { executed.push({ id: '2:1', code }); return Promise.resolve(); } }],
    ['2:2', { url: 'data:text/html;charset=utf-8,<h1>Guest</h1>', isDestroyed: () => false, executeJavaScript: (code) => { executed.push({ id: '2:2', code }); return Promise.resolve(); } }],
  ]);
  const windowWc = { isDestroyed: () => false, getType: () => 'window', on: (ev, fn) => { wcHandlers.win = fn; } };
  const webviewWc = { isDestroyed: () => false, getType: () => 'webview', on: (ev, fn) => { wcHandlers.wv = fn; } };

  const ok = api.installSidecarTranslator({
    app: { on() {} },
    webContents: { getAllWebContents: () => [windowWc, webviewWc] },
    webFrameMain: { fromId: (p, r) => frames.get(`${p}:${r}`) || null },
    Menu,
    Tray: FakeTray,
    dialog,
    readPreload: () => fakePreload,
  });
  assert.equal(ok, true);

  // data:text/html 主帧在普通窗口注入，在 webview 中跳过
  wcHandlers.win({}, true, 2, 1);
  wcHandlers.wv({}, true, 2, 2);
  assert.equal(executed.length, 1);
  assert.equal(executed[0].id, '2:1');

  // Menu.setApplicationMenu：翻译展示副本，但保留原始 menu.items[0].label === '&File' 不破坏后续查找，且正确处理助记符和 check-for-updates
  let updateClickedLabel = null;
  const origAppMenu = {
    items: [
      {
        label: '&File',
        role: 'filemenu',
        submenu: {
          items: [
            { label: 'New Window', accelerator: 'CmdOrCtrl+Shift+N', click: () => {} },
            { id: 'check-for-updates', label: 'Check for Updates', click: (mi) => { updateClickedLabel = mi.label; } },
            { label: 'Connect to WSL', submenu: { items: [{ label: 'Ubuntu', type: 'checkbox', checked: true }] } },
            { type: 'separator' },
            { label: 'Quit', role: 'quit' },
          ],
        },
      },
    ],
  };
  Menu.setApplicationMenu(origAppMenu);
  assert.equal(origAppMenu.items[0].label, '&File'); // 原引用保持不变
  assert.equal(appliedAppMenu.items[0].label, '文件(&F)');
  assert.equal(appliedAppMenu.items[0].role, undefined); // 容器不重复透传 role
  assert.equal(appliedAppMenu.items[0].submenu.items[0].label, '新建窗口');
  assert.equal(appliedAppMenu.items[0].submenu.items[1].label, '检查更新');
  appliedAppMenu.items[0].submenu.items[1].click(appliedAppMenu.items[0].submenu.items[1]);
  assert.equal(updateClickedLabel, 'Check for Updates'); // updater.js 查表兼容
  assert.equal(appliedAppMenu.items[0].submenu.items[2].label, '连接到 WSL');
  assert.equal(appliedAppMenu.items[0].submenu.items[2].submenu.items[0].label, 'Ubuntu');
  assert.equal(appliedAppMenu.items[0].submenu.items[4].label, '退出');
  assert.equal(appliedAppMenu.items[0].submenu.items[4].role, 'quit');

  // Tray：setContextMenu 支持动态更新、双 && 转义与 withSection 混合 MenuItem
  const tray = new FakeTray();
  const baseTrayMenu = Menu.buildFromTemplate([
    { id: 'running-agents', label: 'No agents running', enabled: false },
    { label: 'Deny && Stop' },
    { label: 'Quit' },
  ]);
  assert.equal(baseTrayMenu.items[0].label, '暂无运行中的 Agent');
  assert.equal(baseTrayMenu.items[1].label, '拒绝并停止');
  // 模拟 updateTrayAgentCount 原地改写英文后再 setContextMenu
  baseTrayMenu.items[0].label = '3 agents running';
  tray.setContextMenu(baseTrayMenu);
  assert.equal(trayMenu.items[0].label, '正在运行 3 个 Agent');
  tray.setToolTip('No agents running');
  tray.setTitle('2 agents running');
  assert.equal(trayTip, '暂无运行中的 Agent');
  assert.equal(trayTitle, '正在运行 2 个 Agent');

  // dialog：单/双参数签名、多行 detail 翻译、不修改调用方原对象
  const origDlgOpts = {
    type: 'question',
    title: 'Confirm Quit',
    message: 'Are you sure you want to quit?',
    detail: 'There may be agents or background tasks running.\n\nSign-in page: https://example.com',
    buttons: ['Cancel', 'Quit'],
  };
  await dialog.showMessageBox({ id: 'win1' }, origDlgOpts);
  assert.equal(origDlgOpts.title, 'Confirm Quit');
  const sentDlg = dialogCalls[0].args[1];
  assert.equal(sentDlg.title, '确认退出');
  assert.equal(sentDlg.message, '确定要退出吗？');
  assert.equal(sentDlg.detail, '可能有 Agent 或后台任务正在运行。\n\n登录页面：https://example.com');
  assert.deepEqual(sentDlg.buttons, ['取消', '退出']);

  await dialog.showOpenDialog({ title: 'Open workspace' });
  assert.equal(dialogCalls[1].args[0].title, '打开工作区');

  dialog.showErrorBox('Binary not found', 'Are you sure you want to quit?');
  assert.deepEqual(dialogCalls[2].args, ['未找到可执行文件', '确定要退出吗？']);
});

const SPLIT_DICT = {
  meta: {},
  exact: { Settings: '设置', Delete: '删除' },
  patterns: { 'Running {0} tasks': '正在运行 {0} 个任务' },
  supplementExact: {
    'Stop & send': '停止并发送',
    'Open Plugins': '打开插件',
    'Check for Updates': '检查更新',
  },
  supplementPatterns: {
    'Expires in {0}': '将在 {0} 后过期',
  },
};

async function setupWithEnv(html, { dict = SPLIT_DICT, lang = 'en', prefs = { nativeI18n: 'decline' }, url = 'http://127.0.0.1:45678/index.html', navLang = 'en-US' } = {}) {
  const dom = new JSDOM(`<!doctype html><html lang="${lang}"><head><title>Settings</title></head><body>${html}</body></html>`, {
    runScripts: 'outside-only',
    url,
  });
  const ipcCalls = [];
  const execCalls = [];
  const storage = { items: {} };
  const fakeElectron = {
    ipcRenderer: {
      sendSync(channel) {
        ipcCalls.push({ type: 'sendSync', channel });
        if (channel === 'agy-zh:get-prefs-sync') return { ...prefs };
        return null;
      },
      invoke(channel, payload) {
        ipcCalls.push({ type: 'invoke', channel, payload });
        if (channel === 'agy-zh:set-prefs') {
          Object.assign(prefs, payload);
          return Promise.resolve({ ...prefs });
        }
        if (channel === 'storage:get-items') return Promise.resolve({ ...storage.items });
        if (channel === 'storage:update-items') {
          Object.assign(storage.items, payload);
          return Promise.resolve();
        }
        return Promise.resolve();
      },
    },
    webFrame: {
      executeJavaScript(src) {
        execCalls.push(src);
        dom.window.eval(src);
        return Promise.resolve();
      },
    },
  };

  Object.defineProperty(dom.window.navigator, 'language', { value: navLang, configurable: true });
  dom.window.electron_1 = fakeElectron;

  const code = SRC.replace('/*__AGY_ZH_DICT__*/{}', () => JSON.stringify(dict));
  dom.window.eval(code);
  if (dom.window.document.readyState === 'loading') {
    await new Promise((r) => dom.window.document.addEventListener('DOMContentLoaded', r, { once: true }));
  }
  return { dom, win: dom.window, doc: dom.window.document, api: dom.window.__AGY_ZH__, ipcCalls, execCalls, storage };
}

test('双模式切换与退让：en 全量翻译，lang 切换 zh-CN 后自动进入 supplement 并退让官方已译节点', async () => {
  const { doc, api } = await setupWithEnv(
    '<button id="off">Settings</button><span id="grp"></span><button id="sup">Stop &amp; send</button><p id="mixed">包含 Agent 的官方译文</p><p id="exp">Expires in 5m</p><i id="attr" title="Settings" aria-label="Open Plugins"></i>'
  );
  const grp = doc.getElementById('grp');
  grp.appendChild(doc.createTextNode('Running '));
  grp.appendChild(doc.createTextNode('3'));
  grp.appendChild(doc.createTextNode(' tasks'));
  await flush();

  assert.equal(api.getMode(), 'full');
  assert.equal(doc.getElementById('off').textContent, '设置');
  assert.equal(grp.textContent, '正在运行 3 个任务');
  assert.equal(doc.getElementById('sup').textContent, '停止并发送');
  assert.equal(doc.getElementById('attr').getAttribute('title'), '设置');
  assert.equal(doc.getElementById('attr').getAttribute('aria-label'), '打开插件');

  // 切换到官方中文：mode 变成 supplement，官方已译单节点和 group 干净退让还原，补盲词条与菜单 IPC 仍翻译，含中文节点不二次改写
  doc.documentElement.setAttribute('lang', 'zh-CN');
  await flush();
  assert.equal(api.getMode(), 'supplement');
  assert.equal(doc.getElementById('off').textContent, 'Settings');
  assert.equal(grp.childNodes[0].data, 'Running ');
  assert.equal(grp.childNodes[1].data, '3');
  assert.equal(grp.childNodes[2].data, ' tasks');
  assert.equal(doc.getElementById('sup').textContent, '停止并发送');
  assert.equal(doc.getElementById('exp').textContent, '将在 5m 后过期');
  assert.equal(doc.getElementById('mixed').textContent, '包含 Agent 的官方译文');
  assert.equal(doc.getElementById('attr').getAttribute('title'), 'Settings');
  assert.equal(doc.getElementById('attr').getAttribute('aria-label'), '打开插件');
  assert.equal(api.tr('Settings'), null);
  assert.equal(api.trFull('Settings'), '设置');

  // Electron IPC 菜单始终走全量
  const menu = api.translateMenuItems([{ label: 'Settings' }, { label: 'Check for Updates' }]);
  assert.equal(menu[0].label, '设置');
  assert.equal(menu[1].label, '检查更新');
});

test('冷启动 off -> supplement 补扫 & 用户切回英文尊重 off 模式', async () => {
  const { doc, api } = await setupWithEnv(
    '<button id="off">Settings</button><button id="sup">Stop &amp; send</button>',
    { prefs: { nativeI18n: 'enable' }, lang: 'en' }
  );
  // 已选择开启官方中文，初始 lang="en" 等待官方语言包加载时处于 off，不强改界面
  assert.equal(api.getMode(), 'off');
  assert.equal(doc.getElementById('off').textContent, 'Settings');
  assert.equal(doc.getElementById('sup').textContent, 'Stop & send');

  // 官方语言包就绪，lang 变为 zh-CN：进入 supplement 并补扫已挂载节点
  doc.documentElement.setAttribute('lang', 'zh-CN');
  await flush();
  assert.equal(api.getMode(), 'supplement');
  assert.equal(doc.getElementById('off').textContent, 'Settings');
  assert.equal(doc.getElementById('sup').textContent, '停止并发送');

  // 用户在官方设置切回英文（lang="en"）：进入 off 并退让补盲文案，尊重用户选择
  doc.documentElement.setAttribute('lang', 'en');
  await flush();
  assert.equal(api.getMode(), 'off');
  assert.equal(doc.getElementById('sup').textContent, 'Stop & send');
});

test('被动检测询问卡片：ask 状态弹窗、拒绝持久化、开启解锁并写入 agy.locale', async () => {
  // 场景 1：点击“继续用插件汉化”
  {
    const { win, doc, api, ipcCalls } = await setupWithEnv('<div></div>', { prefs: { nativeI18n: 'ask' } });
    api.handleMendelInfo({ nativeServerEnabled: false, injected: false });
    await new Promise((r) => setTimeout(r, 1300));
    const card = doc.getElementById('agy-zh-native-i18n-prompt');
    assert.ok(card);
    assert.equal(card.getAttribute('data-agy-zh-skip'), '1');
    card.querySelector('[data-action="decline-native"]').click();
    await flush();
    assert.equal(doc.getElementById('agy-zh-native-i18n-prompt'), null);
    assert.ok(ipcCalls.some((c) => c.channel === 'agy-zh:set-prefs' && c.payload.nativeI18n === 'decline'));
    api.stop();
    win.close();
  }

  // 场景 2：点击“开启官方中文”（英文系统自动写入 agy.locale: 'zh-CN'）
  {
    const { win, doc, api, ipcCalls, storage } = await setupWithEnv('<div></div>', { prefs: { nativeI18n: 'ask' }, navLang: 'en-US' });
    api.handleMendelInfo({ nativeServerEnabled: false, injected: false });
    await new Promise((r) => setTimeout(r, 1300));
    const card = doc.getElementById('agy-zh-native-i18n-prompt');
    assert.ok(card);
    card.querySelector('[data-action="enable-native"]').click();
    await new Promise((r) => setTimeout(r, 30));
    assert.ok(ipcCalls.some((c) => c.channel === 'agy-zh:set-prefs' && c.payload.nativeI18n === 'enable'));
    assert.equal(storage.items['agy.locale'], 'zh-CN');
    api.stop();
    win.close();
  }

  // 场景 3：弹窗倒计时期间官方切换为 zh-CN，则自动取消不再弹出
  {
    const { win, doc, api } = await setupWithEnv('<div></div>', { prefs: { nativeI18n: 'ask' } });
    api.handleMendelInfo({ nativeServerEnabled: false, injected: false });
    doc.documentElement.setAttribute('lang', 'zh-CN');
    await new Promise((r) => setTimeout(r, 1300));
    assert.equal(doc.getElementById('agy-zh-native-i18n-prompt'), null);
    api.stop();
    win.close();
  }

  // 场景 4：默认配置（decline）不自动弹窗，通过 Ctrl+Alt+Shift+L（openNativeI18nPrompt）可手动呼出并开启官方中文
  {
    const { win, doc, api, ipcCalls } = await setupWithEnv('<div></div>');
    assert.equal(api.getPrefs().nativeI18n, 'decline');
    api.handleMendelInfo({ nativeServerEnabled: false, injected: false });
    await new Promise((r) => setTimeout(r, 1300));
    assert.equal(doc.getElementById('agy-zh-native-i18n-prompt'), null);
    const manualCard = api.openNativeI18nPrompt();
    assert.ok(manualCard);
    assert.equal(manualCard.getAttribute('data-agy-zh-skip'), '1');
    manualCard.querySelector('[data-action="enable-native"]').click();
    await new Promise((r) => setTimeout(r, 30));
    assert.ok(ipcCalls.some((c) => c.channel === 'agy-zh:set-prefs' && c.payload.nativeI18n === 'enable'));
    api.stop();
    win.close();
  }
});

test('Main World Mendel 钩子：链式保留前序装饰器、被动探测与稳定注入 enable-i18n', async () => {
  const { win, api } = await setupWithEnv('<div></div>', { prefs: { nativeI18n: 'enable' } });
  const prevCalls = [];
  // 通过 set() 挂入前序装饰器，保留本层 Mendel 装饰器
  win.__JETSKI_LS_CLIENT_DECORATOR__ = function (c) {
    prevCalls.push('base');
    return new Proxy(c, {
      get(t, p) { return p === 'baseTagged' ? true : Reflect.get(t, p, t); },
    });
  };
  // 再模拟同级补丁以 Object.defineProperty + Proxy 链式叠加在后面
  let prev2 = win.__JETSKI_LS_CLIENT_DECORATOR__;
  Object.defineProperty(win, '__JETSKI_LS_CLIENT_DECORATOR__', {
    configurable: true,
    enumerable: true,
    get() {
      return function (c) {
        prevCalls.push('sibling');
        const d = typeof prev2 === 'function' ? prev2(c) : c;
        return new Proxy(d, {
          get(t, p) { return p === 'extraTagged' ? true : Reflect.get(t, p, t); },
        });
      };
    },
    set(v) { prev2 = v; },
  });

  const baseClient = {
    async getMendelFlags() {
      return {
        experimentConfig: {
          experiments: [
            { $typeName: 'exa.codeium_common_pb.ExperimentWithVariant', keyString: 'other-flag', disabled: false },
          ],
        },
      };
    },
  };

  const wrapped = win.__JETSKI_LS_CLIENT_DECORATOR__(baseClient);
  assert.deepEqual(prevCalls, ['sibling', 'base']);
  assert.equal(wrapped.extraTagged, true);
  assert.equal(wrapped.baseTagged, true);

  const r1 = await wrapped.getMendelFlags();
  const r2 = await wrapped.getMendelFlags();
  await new Promise((r) => setTimeout(r, 25));
  const f1 = r1.experimentConfig.experiments.find((e) => e.keyString === 'enable-i18n');
  const f2 = r2.experimentConfig.experiments.find((e) => e.keyString === 'enable-i18n');
  assert.ok(f1 && f1.disabled === false);
  assert.equal(f1.$typeName, 'exa.codeium_common_pb.ExperimentWithVariant');
  assert.strictEqual(f1, f2); // 同一对象引用，满足 protobuf 相等缓存
  assert.equal(api.getMendelState().nativeServerEnabled, false);
  assert.equal(api.getMendelState().injected, true);
  api.stop();
  win.close();
});

test('sidecar-main.js：合并 split 词典全量翻译原生壳 & prefs IPC 读写与兜底', async () => {
  const os = await import('node:os');
  const tmpDir = fs.mkdtempSync(path.join(os.default.tmpdir(), 'agy-zh-prefs-'));
  const prefsFile = path.join(tmpDir, 'agy-zh-prefs.json');
  try {
    const sb = {
      globalThis: {},
      require: (m) => {
        if (m === 'fs') return fs;
        if (m === 'path') return path;
        throw new Error(`unexpected require: ${m}`);
      },
      process,
      Object, Array, Map, Set, RegExp, Error, Promise, JSON,
    };
    sb.globalThis = sb;
    vm.runInNewContext(SIDECAR_MAIN_SRC, sb);
    const mod = sb.globalThis.__AGY_ZH_SIDECAR__;

    // 1. 合并 split 词典
    const tr = mod.createShellTranslator(SPLIT_DICT);
    assert.equal(tr.trText('Settings'), '设置');
    assert.equal(tr.trText('Stop & send'), '停止并发送');
    assert.equal(tr.trText('Running 4 tasks'), '正在运行 4 个任务');
    assert.equal(tr.trText('Expires in 10m'), '将在 10m 后过期');

    // 2. prefs IPC 读写与非法值兜底
    const syncListeners = new Map();
    const handlers = new Map();
    const fakeIpcMain = {
      on: (ch, fn) => syncListeners.set(ch, fn),
      handle: (ch, fn) => handlers.set(ch, fn),
      removeAllListeners: (ch) => syncListeners.delete(ch),
      removeHandler: (ch) => handlers.delete(ch),
    };
    assert.equal(mod.installPrefsIpc({ ipcMain: fakeIpcMain, prefsFile, fs, path }), true);

    const ev = {};
    syncListeners.get('agy-zh:get-prefs-sync')(ev);
    assert.deepEqual({ ...ev.returnValue }, { nativeI18n: 'decline' });

    const saved = await handlers.get('agy-zh:set-prefs')({}, { nativeI18n: 'enable' });
    assert.deepEqual({ ...saved }, { nativeI18n: 'enable' });
    assert.equal(JSON.parse(fs.readFileSync(prefsFile, 'utf8')).nativeI18n, 'enable');

    // 非法值回退为 decline
    const bad = await handlers.get('agy-zh:set-prefs')({}, { nativeI18n: 'invalid' });
    assert.deepEqual({ ...bad }, { nativeI18n: 'decline' });

    const ev2 = {};
    syncListeners.get('agy-zh:get-prefs-sync')(ev2);
    assert.deepEqual({ ...ev2.returnValue }, { nativeI18n: 'decline' });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
