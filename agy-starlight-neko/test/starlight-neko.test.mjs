import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { TEMP_ROOT } from '../patcher/lib/app.mjs';
import { loadDep } from '../patcher/lib/deps.mjs';
import {
  MARK_BEGIN,
  MARK_END,
  PRELOAD_SCRIPT,
  CHIBI_ASSET,
} from '../patcher/lib/common.mjs';
import {
  buildStarlightNekoBlock,
  stripStarlightNekoBlock,
} from '../patcher/patch.mjs';
import {
  THEME_SRC_ROOT,
  THEME_RUNTIME_FILES,
  inspectThemePlugin,
  installThemePlugin,
  uninstallThemePlugin,
} from '../scripts/install-theme.mjs';

const { JSDOM } = loadDep('jsdom');
const MOD_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('buildStarlightNekoBlock 正确内联 WebP Data URI 并通过语法检查与幂等剥离', (t) => {
  const block = buildStarlightNekoBlock(PRELOAD_SCRIPT, CHIBI_ASSET);
  assert.ok(block.includes(MARK_BEGIN));
  assert.ok(block.includes(MARK_END));
  assert.ok(block.includes('data:image/webp;base64,'));
  assert.ok(!block.includes('/*__AGY_STARLIGHT_NEKO_DATA_URI__*/'));

  // 写入临时文件通过 node --check
  fs.mkdirSync(TEMP_ROOT, { recursive: true });
  const tmpFile = path.join(TEMP_ROOT, `starlight-neko-check-${process.pid}.js`);
  t.after(() => fs.rmSync(tmpFile, { force: true }));
  const sampleHost = '/*AGY-OTHER-BEGIN*/\nconsole.log(1);\n/*AGY-OTHER-END*/\n';
  fs.writeFileSync(tmpFile, sampleHost + block);
  execFileSync(process.execPath, ['--check', tmpFile], { stdio: 'pipe' });

  // 幂等剥离且不损伤共存补丁
  const stripped = stripStarlightNekoBlock(sampleHost + block);
  assert.ok(stripped.includes('/*AGY-OTHER-BEGIN*/'));
  assert.ok(!stripped.includes(MARK_BEGIN));
  assert.ok(!stripped.includes(MARK_END));
  assert.equal(stripStarlightNekoBlock(stripped), stripped);
});

test('JSDOM：挂件精准对齐输入框顶边、随输入框增高自动上移、切换设置页自动隐藏', () => {
  const dom = new JSDOM(
    '<!doctype html><html><body><div id="root"><div data-testid="agent-input-box"><div id="card" style="border-top:1px solid #a89bff;border-radius:16px;"><textarea></textarea></div></div></div></body></html>',
    { url: 'http://127.0.0.1:4200/', runScripts: 'outside-only' },
  );
  const { window } = dom;
  Object.defineProperty(window, 'innerWidth', { value: 1440, configurable: true });
  Object.defineProperty(window, 'innerHeight', { value: 1080, configurable: true });
  let cardTop = 860;
  let cardHeight = 96;
  const box = window.document.querySelector('[data-testid="agent-input-box"]');
  const card = window.document.getElementById('card');

  const rectOf = () => ({
    left: 420,
    right: 1180,
    top: cardTop,
    bottom: cardTop + cardHeight,
    width: 760,
    height: cardHeight,
  });
  box.getBoundingClientRect = rectOf;
  card.getBoundingClientRect = rectOf;

  // Mock ResizeObserver
  let roCb = null;
  window.ResizeObserver = class {
    constructor(cb) { roCb = cb; }
    observe() {}
    disconnect() {}
  };
  window.requestAnimationFrame = (fn) => fn();

  const block = buildStarlightNekoBlock(PRELOAD_SCRIPT, CHIBI_ASSET);
  vm.runInContext(block, dom.getInternalVMContext());

  const api = window.__AGY_STARLIGHT_NEKO_API__;
  assert.ok(api, '挂件 API 应成功初始化');
  window.document.dispatchEvent(new window.Event('DOMContentLoaded'));

  const pet = window.document.querySelector('[data-agy-starlight-neko="1"]');
  assert.ok(pet, '应挂载哈基米 DOM 节点');
  assert.equal(pet.getAttribute('data-agy-zh-skip'), '1');
  assert.equal(pet.style.display, 'block');
  // left = 1180 - 152 - 22 = 1006, top = 860 - (127 - 12) = 745
  assert.equal(pet.style.transform, 'translate3d(1006px,745px,0)');

  // 模拟贴图或换行使输入框向上增高 90px（top 从 860 变为 770）
  cardTop = 770;
  cardHeight = 186;
  assert.ok(typeof roCb === 'function');
  roCb();
  assert.equal(pet.style.display, 'block');
  // top = 770 - 115 = 655（自动跟随上移 90px，永不遮挡！）
  assert.equal(pet.style.transform, 'translate3d(1006px,655px,0)');

  // 模拟切换到设置/插件页面（输入框被移除）
  box.remove();
  api.syncPosition();
  assert.equal(pet.style.display, 'none');
});

test('原生主题插件同步生命周期（含旧静态 chat-column.svg 清理与目录联接安全防护）', (t) => {
  fs.mkdirSync(TEMP_ROOT, { recursive: true });
  const tempBase = fs.mkdtempSync(path.join(TEMP_ROOT, 'starlight-theme-test-'));
  t.after(() => fs.rmSync(tempBase, { recursive: true, force: true }));

  const dest = path.join(tempBase, 'starlight-neko-theme');
  assert.equal(inspectThemePlugin(dest).status, 'not_installed');

  const inst = installThemePlugin(dest);
  assert.equal(inst.files.length, THEME_RUNTIME_FILES.length);
  assert.equal(inspectThemePlugin(dest).status, 'installed');
  assert.equal(inspectThemePlugin(dest).installed, true);

  // 残留旧版 chat-column.svg 应判定为 outdated
  fs.writeFileSync(path.join(dest, 'assets', 'chat-column.svg'), '<svg/>');
  assert.equal(inspectThemePlugin(dest).status, 'outdated');
  assert.equal(inspectThemePlugin(dest).installed, false);

  // 重新同步后自动清理残留并恢复 installed
  installThemePlugin(dest);
  assert.equal(fs.existsSync(path.join(dest, 'assets', 'chat-column.svg')), false);
  assert.equal(inspectThemePlugin(dest).status, 'installed');

  // 卸载并测试目录联接防护
  assert.equal(uninstallThemePlugin(dest).removed, true);
  assert.equal(inspectThemePlugin(dest).status, 'not_installed');

  fs.symlinkSync(THEME_SRC_ROOT, dest, 'junction');
  assert.equal(inspectThemePlugin(dest).status, 'junction');
  assert.equal(uninstallThemePlugin(dest).removed, true);
  assert.equal(fs.existsSync(path.join(THEME_SRC_ROOT, 'plugin.json')), true);
});
