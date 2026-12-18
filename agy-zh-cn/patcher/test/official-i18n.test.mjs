// official-i18n.mjs、sync-official-i18n.mjs、loadDict 双桶拆分与 2.42.0 appInfo 解析单测
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromeMessageToTemplate, expandIcuMessage, loadOfficialI18nEntries } from '../lib/official-i18n.mjs';
import { normalizeOfficialZh } from '../sync-official-i18n.mjs';
import { loadDict } from '../patch.mjs';
import { appInfo } from '../lib/app.mjs';

test('chromeMessageToTemplate：转换命名占位符与位置占位符', () => {
  assert.equal(
    chromeMessageToTemplate({
      message: 'Could not import cookies for $HOST$ ($COUNT$).',
      placeholders: {
        HOST: { content: '$1' },
        COUNT: { content: '$2' },
      },
    }),
    'Could not import cookies for {0} ({1}).'
  );
  assert.equal(chromeMessageToTemplate({ message: 'Save $$100 for $1' }), 'Save $100 for {0}');
});

test('expandIcuMessage：展开 plural/select 分支并统一 # 与命名占位符序号', () => {
  const res = expandIcuMessage(
    '{COUNT, plural, =1 {Imported # cookie for {site} from Chrome.} other {Imported # cookies for {site} from Chrome.}}',
    '{COUNT, plural, =1 {已从 Chrome 为 {site} 导入 # 个 Cookie。} other {已从 Chrome 为 {site} 导入 # 个 Cookie。}}'
  );
  assert.equal(res.length, 2);
  assert.deepEqual(res[0], {
    en: 'Imported {0} cookie for {1} from Chrome.',
    zh: '已从 Chrome 为 {1} 导入 {0} 个 Cookie。',
    isPattern: true,
  });
  assert.deepEqual(res[1], {
    en: 'Imported {0} cookies for {1} from Chrome.',
    zh: '已从 Chrome 为 {1} 导入 {0} 个 Cookie。',
    isPattern: true,
  });
});

test('loadOfficialI18nEntries：正确划分 coveredKeys 与 untranslatedKeys，缺失文件返回 null', () => {
  assert.equal(loadOfficialI18nEntries({ listAssets: () => ['main.js'] }), null);

  const enJson = {
    '1': { message: 'Settings' },
    '2': { message: 'PRD' },
    '3': { message: '{COUNT, plural, =1 {# item} other {# items}}' },
  };
  const zhJson = {
    '1': { message: '设置' },
    '2': { message: 'PRD' },
    '3': { message: '{COUNT, plural, =1 {# 项} other {# 项}}' },
  };
  const loaded = loadOfficialI18nEntries({
    listAssets: () => ['i18n/en.json', 'i18n/zh-CN.json'],
    readAsset: (name) => Buffer.from(JSON.stringify(name === 'i18n/en.json' ? enJson : zhJson)),
  });
  assert.ok(loaded);
  assert.equal(loaded.coveredKeys.has('Settings'), true);
  assert.equal(loaded.coveredKeys.has('{0} item'), true);
  assert.equal(loaded.coveredKeys.has('{0} items'), true);
  assert.equal(loaded.untranslatedKeys.has('PRD'), true);
});

test('normalizeOfficialZh：将官方译文规范化为符合 glossary 规范的文本', () => {
  assert.equal(
    normalizeOfficialZh('Save rule outside sandbox...', '在沙盒外保存规则...'),
    '在 Sandbox 外保存规则…'
  );
  assert.equal(
    normalizeOfficialZh('Subagent tokens', '子智能体 tokens'),
    '子 Agent Token'
  );
});

test('loadDict：无重复拆分 exact/patterns 与 supplementExact/supplementPatterns，并兼容无 coveredKeys 场景', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-zh-split-'));
  try {
    const dictPath = path.join(tmpDir, 'dict.json');
    const coveredPath = path.join(tmpDir, 'official-covered.json');
    fs.writeFileSync(dictPath, JSON.stringify({
      meta: { appVersion: '2.42.0' },
      exact: { Settings: '设置', 'Stop & send': '停止并发送' },
      patterns: { 'Running {0} tasks': '正在运行 {0} 个任务', 'Expires in {0}': '将在 {0} 后过期' },
    }));
    fs.writeFileSync(coveredPath, JSON.stringify(['Settings', 'Running {0} tasks']));

    // 显式指定 coveredKeys 拆分
    const split = loadDict(dictPath, { coveredKeys: new Set(['Settings', 'Running {0} tasks']), splitOfficial: true });
    assert.deepEqual(split.exact, { Settings: '设置' });
    assert.deepEqual(split.supplementExact, { 'Stop & send': '停止并发送' });
    assert.deepEqual(split.patterns, { 'Running {0} tasks': '正在运行 {0} 个任务' });
    assert.deepEqual(split.supplementPatterns, { 'Expires in {0}': '将在 {0} 后过期' });

    // 关闭拆分时向后兼容
    const legacy = loadDict(dictPath, { splitOfficial: false });
    assert.deepEqual(legacy.exact, { Settings: '设置', 'Stop & send': '停止并发送' });
    assert.deepEqual(legacy.supplementExact, {});
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('appInfo：正确解析 2.42.0 中含 desktopName 字段的真实安装版本', () => {
  const info = appInfo();
  if (info.asarSize > 0) {
    assert.notEqual(info.version, 'unknown');
    assert.match(info.version, /^\d+\.\d+\.\d+/);
  }
});
