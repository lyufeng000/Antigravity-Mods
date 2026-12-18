/* Antigravity 简体中文运行时翻译脚本。
 * 由 patch.mjs 内联进 resources/app.asar 的 dist/preload.js（preload 运行在沙箱里，不能 require 本地文件），
 * 下面的占位注释会被替换成词典 JSON：{ meta, exact, patterns, supplementExact, supplementPatterns }。
 * 支持双模式自适应：
 * - 模式 A（官方中文未开启，mode = 'full'）：使用全量词典翻译主界面；
 * - 模式 B（官方中文已开启，mode = 'supplement'）：主界面只用补盲词典 + 已含中文守卫，不干扰官方中文；
 * - 官方已开但用户主动切回非中文语言（mode = 'off'）：暂停主界面 DOM 翻译，尊重用户选择；
 * - Electron 原生菜单、通知 IPC 及 Sidecar/弹窗页面（plugin://、data:text/html）始终使用全量词典。
 */
(function () {
  'use strict';
  if (typeof globalThis !== 'undefined' && globalThis.__AGY_ZH__) return;
  var DICT = /*__AGY_ZH_DICT__*/{};
  if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return;

  var ATTRS = ['title', 'placeholder', 'aria-label'];
  var PROMPT_ID = 'agy-zh-native-i18n-prompt';
  var CJK_RE = /[\u3400-\u9fff]/;

  // 跳过区域。依据（对 language_server.exe 内嵌 main.js 的静态分析）：
  // - [data-markdown-root]：Markdown 渲染组件的根节点，Agent 回复正文、产物文档、自动化说明（automation-instructions-markdown）都由它渲染；
  //   例外：Toast 归档提示（[data-testid="toast-notification"]）与 NUX 引导卡（[data-testid="nux-card"]）内的 [data-markdown-root] 放行界面文本，
  //   但其内部的 code/pre/kbd/samp/textarea/input/[contenteditable] 等仍严格跳过；
  // - .agy-user-bubble / [data-testid=user-message-bubble]：用户消息气泡（用户自己输入的原文）；
  // - [data-testid=live-user-turn] / [data-testid=live-agent-turn]：语音对话的实时转写文本；
  // - .monaco-editor（代码与差异编辑器）、.xterm（终端）、pre/code（代码块）、textarea / 可编辑区（输入框内容）；
  // - [data-agy-zh-skip]：手动打标的不翻译区域；script/style 等非可见内容。
  var SKIP_BASE = [
    'script', 'style', 'noscript', 'template', 'pre', 'code', 'kbd', 'samp', 'textarea', 'input',
    '[contenteditable]:not([contenteditable="false"])', '.monaco-editor', '.xterm', '[data-agy-zh-skip]',
    '.agy-user-bubble', '[data-testid="user-message-bubble"]',
    '[data-testid="live-user-turn"]', '[data-testid="live-agent-turn"]', '.msg-body'
  ].join(',');
  var MD_ALLOW_ANCESTOR = '[data-testid="toast-notification"],[data-testid="nux-card"]';
  // 命中 SKIP_BASE 但自身的 placeholder/title/aria-label 仍需翻译的元素（输入框本身是界面的一部分，只是内容不能动）
  var ATTR_OK = 'textarea,input,[contenteditable]';

  // ---------- 词典编译 ----------
  var escRe = function (s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); };
  // 计数型/序数型/时长型占位符收紧：防止 "{0} of {1}"、"Turn {0}"、"{0} on"、"{0} results" 等误伤普通英文句子
  var numericSlotRe = function (key, to, part) {
    var esc = escRe(part);
    if (/^\{\d+\}\s+of\s+\{\d+\}$/.test(key)) return '(\\d+(?:[,.:]\\d+)*(?:[kKmM])?\\+?)';
    if (/^Up\s+\{\d+\}$/.test(key) && /^已运行\s*\{\d+\}$/.test(to)) return '([<>~]?\\d[^\\n.!?]{0,30})';
    if (new RegExp('第\\s*' + esc + '\\s*[轮步页张次个条项行]').test(to)) return '(\\d+(?:\\s*\\/\\s*\\d+)?\\+?)';
    if (new RegExp(esc + '\\s*(?:个(?!人|性)|条(?!件|目)|项(?!目)|处(?!理)|张(?!贴)|次(?!数)|轮|步|份|页(?!面)|行(?!为|业|程)|天(?!气)|小时|分钟|秒|周(?!期)|月(?!份)|年(?!份)|%)').test(to)) {
      return '([<>~]?\\d+(?:[,.:]\\d+)*(?:[kKmM])?\\+?)';
    }
    return null;
  };

  function compileDict(exactSources, patternSources) {
    var exact = new Map();
    for (var si = 0; si < exactSources.length; si++) {
      var src = exactSources[si] || {};
      for (var ek in src) {
        if (typeof src[ek] === 'string' && src[ek] !== '') exact.set(ek.trim(), src[ek]);
      }
    }

    var pre = new Map(), suf = new Map(), gen = [], pats = [];
    var seenPat = new Set();
    for (var pi = 0; pi < patternSources.length; pi++) {
      var psrc = patternSources[pi] || {};
      for (var pk in psrc) {
        var to = psrc[pk];
        if (typeof to !== 'string' || to === '') continue;
        var key = pk.trim();
        if (seenPat.has(key)) continue;
        seenPat.add(key);
        var litText = key.replace(/\{\d+\}/g, '');
        if (!/[A-Za-z]/.test(litText)) continue;
        var litLetters = (litText.match(/[A-Za-z]/g) || []).length;
        var litWords = (litText.match(/[A-Za-z]+/g) || []).length;
        // 极短字面量或无标点单单词（非冒号）模板的自由捕获保护，防止 "On {0}" / "in {0}" / "New {0}" / "Connect {0}" / "Install {0}" 等误吞完整英文长句
        var shortGuard = (litLetters <= 6 || (litWords === 1 && !/[()[\]"{},.:;!?#]/.test(litText))) && litText.indexOf(':') < 0;
        var maxCapWords = litLetters <= 4 ? 4 : 6;
        var parts = key.split(/(\{\d+\})/);
        var re = '^', nums = [], seen = {}, lit = 0, opt = false, guarded = [];
        for (var i = 0; i < parts.length; i++) {
          var part = parts[i];
          var ph = /^\{(\d+)\}$/.exec(part);
          if (ph) {
            // 紧贴单词末尾、译文又没用到的占位符是英文单复数后缀（"{0} tool{1} enabled"），中文省略，按可选后缀匹配
            if (i > 0 && /[A-Za-z]$/.test(parts[i - 1]) && !/^[A-Za-z]/.test(parts[i + 1] || '') && to.indexOf(part) < 0) {
              re += '(?:s|es|ies)?'; opt = true; continue;
            }
            if (seen[ph[1]]) { re += '\\' + seen[ph[1]]; continue; }
            nums.push(ph[1]); seen[ph[1]] = nums.length;
            var nre = numericSlotRe(key, to, part);
            if (nre) { re += nre; }
            else { re += '([\\s\\S]+?)'; if (shortGuard) guarded.push(nums.length); }
          } else { re += escRe(part); lit += part.length; }
        }
        if (!nums.length && !opt) continue;
        pats.push({
          re: new RegExp(re + '$'), nums: nums, to: to, lit: lit, minLen: lit + nums.length,
          first: parts[0], last: parts[parts.length - 1], guarded: guarded, maxCapWords: maxCapWords
        });
      }
    }
    // 字面量越长越具体，优先匹配（"Delete {0} files" 先于 "Delete {0}"）
    pats.sort(function (a, b) { return b.lit - a.lit; });
    pats.forEach(function (p, idx) {
      p.rank = idx;
      var bucket, k;
      if (p.first) { bucket = pre; k = p.first[0]; } else if (p.last) { bucket = suf; k = p.last[p.last.length - 1]; }
      if (!bucket) { gen.push(p); return; }
      if (!bucket.has(k)) bucket.set(k, []);
      bucket.get(k).push(p);
    });

    return { exact: exact, pre: pre, suf: suf, gen: gen, pats: pats, cache: new Map() };
  }

  var fullStore = compileDict(
    [DICT.exact, DICT.supplementExact],
    [DICT.patterns, DICT.supplementPatterns]
  );
  var supStore = compileDict(
    [DICT.supplementExact],
    [DICT.supplementPatterns]
  );

  if (!fullStore.exact.size && !fullStore.pats.length) return; // 未注入词典（模板原样运行）时什么都不做

  var matchPat = function (p, k) {
    var m = p.re.exec(k);
    if (!m) return null;
    if (p.guarded.length) {
      var words = 0;
      for (var i = 0; i < p.guarded.length; i++) {
        var cap = m[p.guarded[i]].trim();
        if (!cap) continue;
        if (/\n|[.!?…](?:\s|$)|[,;]\s/.test(cap)) return null;
        words += cap.split(/\s+/).length;
        if (words > p.maxCapWords) return null;
      }
    }
    return m;
  };

  var trExactWith = function (store, v) {
    var t = v.trim();
    var hit = t && store.exact.get(t);
    return hit ? v.replace(t, function () { return hit; }) : v;
  };
  var trCoreWith = function (store, k, depth) {
    depth = depth || 0;
    var hit = store.exact.get(k);
    if (hit) return hit;
    var best = null, bestM = null;
    var lists = [store.pre.get(k[0]), store.suf.get(k[k.length - 1]), store.gen];
    for (var li = 0; li < 3; li++) {
      var list = lists[li];
      if (!list) continue;
      for (var j = 0; j < list.length; j++) {
        var p = list[j];
        if (best && p.rank >= best.rank) break;
        if (k.length < p.minLen) continue;
        var m = matchPat(p, k);
        if (m) { best = p; bestM = m; break; }
      }
    }
    if (!best) return null;
    var caps = {};
    best.nums.forEach(function (n, gi) { caps[n] = bestM[gi + 1]; });
    // 捕获值本身能翻译时递归翻译（例如 "Delete {0}" 中的 {0}、"refresh in {0}" 中的 "6 days, 21 hours"）；
    // 捕获值一定比原文短，递归必然终止，这里再限制深度防止意外
    return best.to.replace(/\{(\d+)\}/g, function (all, n) {
      if (!(n in caps)) return all;
      var c = caps[n];
      if (depth >= 2) return trExactWith(store, c);
      var t = c.trim(), sub = t && /[A-Za-z]/.test(t) ? trCoreWith(store, t, depth + 1) : null;
      return sub == null ? c : c.replace(t, function () { return sub; });
    });
  };

  var lookupWith = function (store, s) {
    if (!s || !/[A-Za-z]/.test(s)) return null;
    var k = s.trim();
    var r;
    if (store.cache.has(k)) r = store.cache.get(k);
    else {
      r = trCoreWith(store, k, 0);
      if (store.cache.size > 20000) store.cache.clear();
      store.cache.set(k, r);
    }
    if (r == null || r === k) return null;
    var lead = s.length - s.replace(/^\s+/, '').length;
    var trail = s.length - s.replace(/\s+$/, '').length;
    return s.slice(0, lead) + r + s.slice(s.length - trail);
  };

  // ---------- 窗口环境判定 & 偏好/模式状态 ----------
  var isMainHubWindow = function () {
    try {
      if (typeof window === 'undefined') return false;
      if (window.top && window.self && window.top !== window.self) return false;
      var proto = window.location && window.location.protocol;
      if (proto === 'plugin:' || proto === 'data:' || proto === 'file:' || proto === 'chrome-extension:') return false;
      if (typeof process !== 'undefined' && Array.isArray(process.argv)) {
        for (var i = 0; i < process.argv.length; i++) {
          var a = process.argv[i];
          if (a === '--agy-backend=ssh' || (typeof a === 'string' && a.indexOf('--agy-backend=ssh') === 0)) return false;
        }
      }
      return true;
    } catch (_) {
      return false;
    }
  };
  var MAIN_HUB = isMainHubWindow();

  var isZhLang = function (lang) {
    return typeof lang === 'string' && /^zh(?:$|[-_])/i.test(lang.trim());
  };

  var normalizePrefs = function (raw) {
    var v = raw && raw.nativeI18n;
    return { nativeI18n: (v === 'enable' || v === 'ask' || v === 'decline') ? v : 'decline' };
  };

  var getElectronMod = function () {
    try {
      if (typeof electron_1 !== 'undefined' && electron_1) return electron_1;
    } catch (_) {}
    try {
      if (typeof require === 'function') {
        var mod = require('electron');
        if (mod) return mod;
      }
    } catch (_) {}
    return null;
  };

  var elMod = getElectronMod();
  var ipcRef = elMod && elMod.ipcRenderer ? elMod.ipcRenderer : null;
  var webFrameRef = elMod && elMod.webFrame ? elMod.webFrame : null;

  var prefs = { nativeI18n: 'decline' };
  if (MAIN_HUB && ipcRef && typeof ipcRef.sendSync === 'function') {
    try {
      var loadedPrefs = ipcRef.sendSync('agy-zh:get-prefs-sync');
      if (loadedPrefs && typeof loadedPrefs === 'object') prefs = normalizePrefs(loadedPrefs);
    } catch (_) {}
  }

  var mendelState = {
    received: false,
    nativeServerEnabled: false,
    injected: false,
  };
  var nativeI18nActive = prefs.nativeI18n === 'enable';
  var activeMode = 'full';

  var computeMode = function () {
    if (!MAIN_HUB) return 'full';
    var lang = (document.documentElement && document.documentElement.getAttribute('lang')) || '';
    if (isZhLang(lang)) return 'supplement';
    if (nativeI18nActive) return 'off';
    return 'full';
  };
  activeMode = computeMode();

  // 对外的翻译函数：按 trim 后整段匹配，保留原文首尾空白；无译文返回 null
  var trFull = function (s) {
    return lookupWith(fullStore, s);
  };
  var tr = function (s) {
    if (!s || !/[A-Za-z]/.test(s)) return null;
    if (activeMode === 'off') return null;
    if (activeMode === 'supplement') {
      if (CJK_RE.test(s)) return null;
      return lookupWith(supStore, s);
    }
    return lookupWith(fullStore, s);
  };

  // ---------- 漏译收集 ----------
  // 有些文字由服务器运行时下发（额度说明、布局选项等），静态提取看不到。
  // 这里记录界面上出现过、但词典里没有的英文；按 Ctrl+Alt+Shift+Z 复制到剪贴板，交给维护者补译。
  var known = new Set();
  var collectKnown = function (o) {
    if (!o) return;
    for (var nk in o) if (o[nk] == null) known.add(nk.trim());
  };
  collectKnown(DICT.exact); collectKnown(DICT.patterns);
  collectKnown(DICT.supplementExact); collectKnown(DICT.supplementPatterns);
  var misses = new Map();
  var record = function (s) {
    if (activeMode !== 'full') return;
    if (!s || misses.size >= 3000) return;
    var t = s.trim();
    if (t.length < 2 || t.length > 300 || !/[A-Za-z]{2,}/.test(t) || known.has(t) || CJK_RE.test(t)) return;
    if (/^[\w.\-/:@#%+=~]+$/.test(t) && !/^[A-Z][a-z]+$/.test(t)) return; // 路径、标识符、数字、版本号
    misses.set(t, (misses.get(t) || 0) + 1);
  };
  var copyMisses = function () {
    var text = Array.from(misses.keys()).sort().join('\n');
    var done = function (ok) {
      var tip = document.createElement('div');
      tip.setAttribute('data-agy-zh-skip', '');
      tip.textContent = ok ? '[agy-zh] 已复制 ' + misses.size + ' 条未翻译文字到剪贴板' : '[agy-zh] 复制失败';
      tip.style.cssText = 'position:fixed;z-index:2147483647;left:50%;bottom:32px;transform:translateX(-50%);padding:8px 14px;border-radius:8px;background:#222;color:#fff;font:13px sans-serif;box-shadow:0 4px 16px rgba(0,0,0,.3)';
      document.body.appendChild(tip);
      setTimeout(function () { tip.remove(); }, 2500);
    };
    var fallback = function () {
      try {
        var ta = document.createElement('textarea');
        ta.value = text; ta.style.cssText = 'position:fixed;left:-9999px';
        document.body.appendChild(ta); ta.select();
        var ok = document.execCommand('copy'); ta.remove(); done(ok);
      } catch (e) { done(false); }
    };
    try { navigator.clipboard.writeText(text).then(function () { done(true); }, fallback); } catch (e) { fallback(); }
  };

  // ---------- Electron 原生菜单与通知 IPC 拦截（始终全量） ----------
  var translateMenuItems = function (items) {
    if (!Array.isArray(items)) return items;
    return items.map(function (item) {
      if (!item || typeof item !== 'object') return item;
      var copy = Object.assign({}, item);
      if (typeof copy.label === 'string') {
        var r = trFull(copy.label);
        if (r != null) copy.label = r;
        else record(copy.label);
      }
      if (typeof copy.sublabel === 'string') {
        var sr = trFull(copy.sublabel);
        if (sr != null) copy.sublabel = sr;
      }
      if (typeof copy.toolTip === 'string') {
        var tt = trFull(copy.toolTip);
        if (tt != null) copy.toolTip = tt;
      }
      if (Array.isArray(copy.submenu)) copy.submenu = translateMenuItems(copy.submenu);
      if (Array.isArray(copy.items)) copy.items = translateMenuItems(copy.items);
      return copy;
    });
  };

  var translateNotificationOptions = function (opts) {
    if (!opts || typeof opts !== 'object' || Array.isArray(opts)) return opts;
    var copy = Object.assign({}, opts);
    if (typeof copy.title === 'string') {
      var t = trFull(copy.title);
      if (t != null) copy.title = t;
      else record(copy.title);
    }
    if (typeof copy.body === 'string') {
      var b = trFull(copy.body);
      if (b != null) copy.body = b;
      else record(copy.body);
    }
    return copy;
  };

  var installIpcHook = function (ipc) {
    if (!ipc) {
      ipc = ipcRef || (getElectronMod() && getElectronMod().ipcRenderer);
    }
    if (!ipc || typeof ipc.invoke !== 'function') return false;
    if (ipc.invoke.__agyZhWrapped) return true;
    var origInvoke = ipc.invoke;
    var wrappedInvoke = function (channel) {
      var args = Array.prototype.slice.call(arguments);
      try {
        if (channel === 'window:show-context-menu' && Array.isArray(args[1])) {
          args[1] = translateMenuItems(args[1]);
        } else if (channel === 'notification:send' && args[1] && typeof args[1] === 'object') {
          args[1] = translateNotificationOptions(args[1]);
        }
      } catch (e) { /* 翻译异常不影响原 IPC 调用 */ }
      return origInvoke.apply(this, args);
    };
    wrappedInvoke.__agyZhWrapped = true;
    try {
      ipc.invoke = wrappedInvoke;
      if (ipc.invoke === wrappedInvoke) return true;
    } catch (e) { /* 只读属性，回退 defineProperty */ }
    try {
      Object.defineProperty(ipc, 'invoke', {
        value: wrappedInvoke,
        configurable: true,
        writable: true
      });
      return ipc.invoke === wrappedInvoke;
    } catch (e) {
      return false;
    }
  };
  // preload 阶段立即挂载 IPC 拦截，无需等待 DOMContentLoaded
  installIpcHook();

  // ---------- Main World Mendel 检测与按需解锁 ----------
  // 注意：注入函数必须完全自包含，不得引用外层闭包变量
  var MENDEL_TOKEN = Math.random().toString(36).slice(2) + Date.now().toString(36);
  function installMainWorldMendelHook(shouldUnlock, bridgeToken) {
    if (globalThis.__AGY_ZH_MENDEL_HOOKED__) return;
    Object.defineProperty(globalThis, '__AGY_ZH_MENDEL_HOOKED__', { value: true });

    var cachedFlag = null;
    function getInjectedFlag(existingList) {
      var typeName = 'exa.codeium_common_pb.ExperimentWithVariant';
      if (Array.isArray(existingList)) {
        for (var i = 0; i < existingList.length; i++) {
          var item = existingList[i];
          if (item && typeof item.$typeName === 'string' && item.$typeName) {
            typeName = item.$typeName;
            break;
          }
        }
      }
      if (!cachedFlag || cachedFlag.$typeName !== typeName) {
        cachedFlag = {
          $typeName: typeName,
          keyString: 'enable-i18n',
          disabled: false,
          payload: { case: undefined, value: undefined }
        };
      }
      return cachedFlag;
    }

    function wrapClient(client) {
      if (!client || typeof client !== 'object' || client.__agyZhMendelWrapped) return client;
      return new Proxy(client, {
        get: function (target, prop) {
          if (prop === '__agyZhMendelWrapped') return true;
          var orig = Reflect.get(target, prop, target);
          if (prop !== 'getMendelFlags' || typeof orig !== 'function') return orig;
          return function () {
            var p = Reflect.apply(orig, target, arguments);
            return Promise.resolve(p).then(function (res) {
              var expCfg = res && res.experimentConfig;
              var list = expCfg && Array.isArray(expCfg.experiments) ? expCfg.experiments : null;
              var nativeServerEnabled = false;
              var idx = -1;
              if (list) {
                for (var i = 0; i < list.length; i++) {
                  var ex = list[i];
                  if (ex && ex.keyString === 'enable-i18n') {
                    idx = i;
                    if (!ex.disabled) nativeServerEnabled = true;
                    break;
                  }
                }
              }
              try {
                if (typeof globalThis.postMessage === 'function') {
                  globalThis.postMessage({
                    __agyZhMendel: bridgeToken || true,
                    nativeServerEnabled: nativeServerEnabled,
                    injected: Boolean(shouldUnlock && !nativeServerEnabled)
                  }, '*');
                }
              } catch (_) {}

              if (!shouldUnlock || nativeServerEnabled || !expCfg) return res;
              var flag = getInjectedFlag(list);
              var nextList = list ? list.slice() : [];
              if (idx >= 0) nextList[idx] = flag;
              else nextList.push(flag);
              return Object.assign({}, res, {
                experimentConfig: Object.assign({}, expCfg, { experiments: nextList })
              });
            });
          };
        }
      });
    }

    var prevDecorator = globalThis.__JETSKI_LS_CLIENT_DECORATOR__;
    Object.defineProperty(globalThis, '__JETSKI_LS_CLIENT_DECORATOR__', {
      configurable: true,
      enumerable: true,
      get: function () {
        return function (client) {
          var decorated = typeof prevDecorator === 'function' ? prevDecorator(client) : client;
          return wrapClient(decorated);
        };
      },
      set: function (nextFn) {
        prevDecorator = nextFn;
      }
    });
  }

  if (MAIN_HUB && webFrameRef && typeof webFrameRef.executeJavaScript === 'function') {
    try {
      var hookSrc = '(' + installMainWorldMendelHook.toString() + ')(' + JSON.stringify(prefs.nativeI18n === 'enable') + ',' + JSON.stringify(MENDEL_TOKEN) + ');';
      Promise.resolve(webFrameRef.executeJavaScript(hookSrc)).catch(function () {});
    } catch (_) {}
  }

  // ---------- DOM 写入与死循环防护 ----------
  var orig = new WeakMap();     // 文本节点 -> 英文原值
  var written = new WeakMap();  // 文本节点 -> 我们写入的值
  var textGroup = new WeakMap();// 文本节点 -> 所属多节点分组数组
  var trackedTexts = new Set(); // 已改写文本节点（供模式退让）
  var oAttr = new WeakMap();    // 元素 -> {属性: 英文原值}
  var wAttr = new WeakMap();    // 元素 -> {属性: 我们写入的值}
  var trackedAttrEls = new Set(); // 已改写属性的元素（供模式退让）
  var burst = new WeakMap();    // 节点 -> {t, n}：1 秒内被我们改写的次数
  var frozen = new WeakSet();   // 熔断后不再处理的节点（与其他脚本来回改写时）
  var stats = { writes: 0, frozen: 0, scans: 0, lastScanMs: 0 };
  var now = function () { return (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now(); };

  var allow = function (node) {
    if (frozen.has(node)) return false;
    var t = Date.now(), b = burst.get(node);
    if (!b || t - b.t > 1000) { b = { t: t, n: 0 }; burst.set(node, b); }
    if (++b.n > 30) { frozen.add(node); stats.frozen++; return false; }
    return true;
  };
  var writeText = function (node, v) {
    written.set(node, v);
    trackedTexts.add(node);
    if (node.data !== v && allow(node)) { node.data = v; stats.writes++; }
  };
  // 取文本节点当前的英文原值：当前值等于我们写入的值说明没被外部改过，否则以当前值为新的原值
  var origOf = function (node) {
    var cur = node.data;
    if (written.has(node) && written.get(node) === cur) return orig.get(node);
    orig.set(node, cur);
    written.delete(node);
    return cur;
  };

  var processText = function (node) {
    if (frozen.has(node)) return;
    var o = origOf(node);
    var r = tr(o);
    if (r == null) record(o);
    var want = r == null ? o : r;
    if (want !== node.data) writeText(node, want);
    else if (r != null) { written.set(node, want); trackedTexts.add(node); }
  };

  // React 的 createElement("span", null, "Running ", n, " tasks") 会渲染成多个相邻文本节点：拼接后整体匹配
  var processGroup = function (texts) {
    var origs = texts.map(origOf);
    var r = tr(origs.join(''));
    if (r == null) { record(origs.join('')); texts.forEach(processText); return; }
    for (var g = 0; g < texts.length; g++) textGroup.set(texts[g], texts);
    writeText(texts[0], r);
    for (var i = 1; i < texts.length; i++) writeText(texts[i], '');
  };

  var processAttrs = function (el) {
    for (var i = 0; i < ATTRS.length; i++) {
      var name = ATTRS[i];
      var cur = el.getAttribute(name);
      if (cur == null || !/[A-Za-z]/.test(cur) && !(wAttr.get(el) || {})[name]) continue;
      var wa = wAttr.get(el), oa = oAttr.get(el);
      if (!wa) { wa = {}; wAttr.set(el, wa); }
      if (!oa) { oa = {}; oAttr.set(el, oa); }
      var o;
      if (wa[name] === cur) o = oa[name];
      else { o = cur; oa[name] = cur; delete wa[name]; }
      var r = tr(o);
      if (r == null) {
        record(o);
        if (cur !== o) {
          wa[name] = o;
          if (allow(el)) { el.setAttribute(name, o); stats.writes++; }
        }
        continue;
      }
      wa[name] = r;
      trackedAttrEls.add(el);
      if (r !== cur && allow(el)) { el.setAttribute(name, r); stats.writes++; }
    }
  };

  // 处理一个元素自身：属性 + 直接文本子节点（全为文本且 ≥2 个时按分组处理）
  var processShallow = function (el) {
    if (el.hasAttribute && (el.hasAttribute('title') || el.hasAttribute('placeholder') || el.hasAttribute('aria-label'))) processAttrs(el);
    var texts = null, allText = true;
    for (var c = el.firstChild; c; c = c.nextSibling) {
      if (c.nodeType === 3) (texts || (texts = [])).push(c);
      else if (c.nodeType !== 8) allText = false;
    }
    if (!texts) return;
    if (allText && texts.length >= 2) processGroup(texts);
    else for (var i = 0; i < texts.length; i++) processText(texts[i]);
  };

  var isSkippedMarkdown = function (el) {
    return !!(el.hasAttribute && el.hasAttribute('data-markdown-root') && !el.closest(MD_ALLOW_ANCESTOR));
  };
  // 0：正常；1：自身命中跳过但可翻译属性；2：完全跳过
  var skipState = function (el) {
    var p = el.parentElement;
    if (p) {
      if (p.closest(SKIP_BASE)) return 2;
      for (var md = p.closest('[data-markdown-root]'); md; md = md.parentElement && md.parentElement.closest('[data-markdown-root]')) {
        if (!md.closest(MD_ALLOW_ANCESTOR)) return 2;
      }
    }
    if (el.matches(SKIP_BASE)) return el.matches(ATTR_OK) ? 1 : 2;
    if (isSkippedMarkdown(el)) return 2;
    return 0;
  };

  var filter = {
    acceptNode: function (el) {
      if (el.matches(SKIP_BASE)) {
        if (el.matches(ATTR_OK)) processAttrs(el);
        return 2; // NodeFilter.FILTER_REJECT：跳过整棵子树
      }
      if (isSkippedMarkdown(el)) return 2;
      return 1;   // NodeFilter.FILTER_ACCEPT
    }
  };
  // 遍历子树（root 自身的跳过状态由调用方判断）
  var walk = function (root) {
    processShallow(root);
    var w = document.createTreeWalker(root, 1 /* SHOW_ELEMENT */, filter);
    var el;
    while ((el = w.nextNode())) processShallow(el);
  };
  var scan = function (root) {
    root = root || document.documentElement;
    if (!root) return;
    var t0 = now();
    var s = root.nodeType === 1 ? skipState(root) : 0;
    if (s === 0) walk(root); else if (s === 1) processAttrs(root);
    stats.scans++;
    stats.lastScanMs = now() - t0;
    if (started) observer.takeRecords(); // 手动扫描时同样丢弃自己写入的记录
  };

  // ---------- 模式切换退让与重建 ----------
  var reconcileTrackedNodes = function () {
    var handledGroups = new Set();
    trackedTexts.forEach(function (node) {
      if (!node || !node.isConnected) { trackedTexts.delete(node); return; }
      var grp = textGroup.get(node);
      if (grp) {
        if (handledGroups.has(grp)) return;
        handledGroups.add(grp);
        var allWrittenMatch = true;
        for (var i = 0; i < grp.length; i++) {
          var gn = grp[i];
          if (!gn.isConnected || !written.has(gn) || written.get(gn) !== gn.data) {
            allWrittenMatch = false;
            break;
          }
        }
        if (allWrittenMatch) {
          for (var j = 0; j < grp.length; j++) {
            var member = grp[j];
            var origVal = orig.get(member);
            if (typeof origVal === 'string' && member.data !== origVal) {
              member.data = origVal;
            }
            written.delete(member);
            textGroup.delete(member);
            trackedTexts.delete(member);
          }
          if (activeMode !== 'off') processGroup(grp);
        }
        return;
      }

      if (!written.has(node) || written.get(node) !== node.data) {
        trackedTexts.delete(node);
        return;
      }
      var o = orig.get(node);
      if (typeof o !== 'string') return;
      var want = activeMode === 'off' ? null : tr(o);
      var targetText = want == null ? o : want;
      if (node.data !== targetText) node.data = targetText;
      if (want == null) {
        written.delete(node);
        trackedTexts.delete(node);
      } else {
        written.set(node, want);
      }
    });

    trackedAttrEls.forEach(function (el) {
      if (!el || !el.isConnected) { trackedAttrEls.delete(el); return; }
      var wa = wAttr.get(el), oa = oAttr.get(el);
      if (!wa || !oa) { trackedAttrEls.delete(el); return; }
      var stillTracked = false;
      for (var i = 0; i < ATTRS.length; i++) {
        var name = ATTRS[i];
        if (!Object.prototype.hasOwnProperty.call(wa, name)) continue;
        var cur = el.getAttribute(name);
        if (cur !== wa[name]) { delete wa[name]; continue; }
        var origAttr = oa[name];
        if (typeof origAttr !== 'string') { delete wa[name]; continue; }
        var wantAttr = activeMode === 'off' ? null : tr(origAttr);
        var nextAttr = wantAttr == null ? origAttr : wantAttr;
        if (cur !== nextAttr) el.setAttribute(name, nextAttr);
        if (wantAttr == null) {
          delete wa[name];
        } else {
          wa[name] = wantAttr;
          stillTracked = true;
        }
      }
      if (!stillTracked) trackedAttrEls.delete(el);
    });

    if (started) observer.takeRecords();
  };

  // ---------- 增量处理 ----------
  var observer = new MutationObserver(function (list) {
    if (activeMode === 'off') return;
    var deep = new Set(), shallow = new Set(), attrs = new Set();
    for (var i = 0; i < list.length; i++) {
      var m = list[i], t = m.target;
      if (m.type === 'characterData') {
        // 自己写入产生的记录在回调末尾已被 takeRecords 丢弃，这里收到的都是外部（React）改写：
        // 以当前值为新原值（即使它恰好等于我们之前写入的值，例如单复数后缀被改成空串）
        written.delete(t);
        if (t.parentNode && t.parentNode.nodeType === 1) shallow.add(t.parentNode);
      } else if (m.type === 'attributes') {
        var wa = wAttr.get(t);
        if (wa) delete wa[m.attributeName];
        attrs.add(t);
      } else {
        if (t.nodeType === 1) shallow.add(t);
        for (var j = 0; j < m.addedNodes.length; j++) {
          var n = m.addedNodes[j];
          if (n.nodeType === 1) deep.add(n);
        }
      }
    }
    deep.forEach(function (el) {
      if (!el.isConnected) return;
      var s = skipState(el);
      if (s === 0) walk(el); else if (s === 1) processAttrs(el);
      shallow.delete(el); attrs.delete(el);
    });
    shallow.forEach(function (el) {
      if (el.isConnected && skipState(el) === 0) { processShallow(el); attrs.delete(el); }
    });
    attrs.forEach(function (el) {
      if (el.isConnected && skipState(el) !== 2) processAttrs(el);
    });
    observer.takeRecords(); // 丢弃本轮自己写入产生的记录，防止自激
  });

  // ---------- 询问官方中文弹窗 UI ----------
  var promptTimer = null;
  var cancelPromptTimer = function () {
    if (promptTimer !== null) { clearTimeout(promptTimer); promptTimer = null; }
  };
  var removePrompt = function () {
    cancelPromptTimer();
    var el = document.getElementById(PROMPT_ID);
    if (el && el.parentNode) el.parentNode.removeChild(el);
  };

  var savePrefsAndMaybeLocale = function (nextNativeI18n, shouldReload) {
    prefs = normalizePrefs({ nativeI18n: nextNativeI18n });
    var ipc = ipcRef || (getElectronMod() && getElectronMod().ipcRenderer);
    var p = Promise.resolve();
    if (ipc && typeof ipc.invoke === 'function') {
      p = Promise.resolve(ipc.invoke('agy-zh:set-prefs', { nativeI18n: prefs.nativeI18n }))
        .catch(function () {})
        .then(function () {
          if (nextNativeI18n !== 'enable') return;
          var navLang = (typeof navigator !== 'undefined' && navigator.language) ? navigator.language : '';
          if (isZhLang(navLang)) return;
          return Promise.resolve(ipc.invoke('storage:get-items')).then(function (items) {
            if (!items || !items['agy.locale']) {
              return ipc.invoke('storage:update-items', { 'agy.locale': 'zh-CN' });
            }
          }).catch(function () {});
        });
    }
    return p.then(function () {
      if (shouldReload && typeof window !== 'undefined' && window.location && typeof window.location.reload === 'function') {
        try { window.location.reload(); } catch (_) {}
      }
      return prefs;
    });
  };

  var showNativeI18nPrompt = function (force) {
    if (!MAIN_HUB || !document.body) return null;
    if (!force && prefs.nativeI18n !== 'ask') return null;
    if (!force && isZhLang((document.documentElement && document.documentElement.getAttribute('lang')) || '')) return null;
    removePrompt();

    var card = document.createElement('div');
    card.id = PROMPT_ID;
    card.setAttribute('data-agy-zh-skip', '1');
    card.style.cssText = [
      'position:fixed', 'right:20px', 'bottom:20px', 'z-index:2147483646',
      'width:340px', 'max-width:calc(100vw - 40px)',
      'background:rgba(28,30,34,0.96)', 'color:#f3f4f6',
      'border:1px solid rgba(255,255,255,0.14)', 'border-radius:12px',
      'padding:14px 16px', 'box-shadow:0 12px 32px rgba(0,0,0,0.45)',
      'font:13px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif',
      'backdrop-filter:blur(10px)'
    ].join(';');

    var header = document.createElement('div');
    header.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px';
    var title = document.createElement('div');
    title.style.cssText = 'font-weight:600;font-size:13.5px;color:#fff';
    var closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.textContent = '×';
    closeBtn.title = '稍后再说';
    closeBtn.style.cssText = 'background:transparent;border:none;color:#9ca3af;cursor:pointer;font-size:16px;line-height:1;padding:2px 4px';
    closeBtn.onclick = function () { removePrompt(); };
    header.appendChild(title);
    header.appendChild(closeBtn);

    var desc = document.createElement('div');
    desc.style.cssText = 'font-size:12px;color:#d1d5db;margin-bottom:12px';

    var actions = document.createElement('div');
    actions.style.cssText = 'display:flex;align-items:center;gap:8px;flex-wrap:wrap';

    var isUnlocked = prefs.nativeI18n === 'enable';
    var isNativeOn = mendelState.nativeServerEnabled;

    if (isNativeOn) {
      title.textContent = '官方内置中文已开启';
      desc.textContent = '当前官方中文已由服务端默认开启，汉化插件正处于补盲模式（继续翻译菜单、Swarm 面板及未译文案）。';
      var okBtn = document.createElement('button');
      okBtn.type = 'button';
      okBtn.textContent = '知道了';
      okBtn.style.cssText = 'padding:6px 12px;border-radius:7px;border:none;background:#2563eb;color:#fff;cursor:pointer;font-size:12px;font-weight:500';
      okBtn.onclick = function () { removePrompt(); };
      actions.appendChild(okBtn);
    } else if (isUnlocked) {
      title.textContent = '官方内置中文已解锁';
      desc.textContent = '当前已启用官方内置中文，汉化插件已自动切换为补盲模式。如需恢复纯插件全量汉化，可随时切回。';
      var revertBtn = document.createElement('button');
      revertBtn.type = 'button';
      revertBtn.setAttribute('data-action', 'disable-native');
      revertBtn.textContent = '切回纯插件汉化';
      revertBtn.style.cssText = 'padding:6px 12px;border-radius:7px;border:none;background:#374151;color:#fff;cursor:pointer;font-size:12px;font-weight:500';
      revertBtn.onclick = function () {
        removePrompt();
        savePrefsAndMaybeLocale('decline', true);
      };
      actions.appendChild(revertBtn);
    } else {
      title.textContent = '发现 Antigravity 内置官方中文未开启';
      desc.textContent = '当前版本已内置官方简体中文。开启后将启用官方中文与设置里的语言选项，本插件自动切换为补盲模式（继续翻译菜单、Swarm 面板及未译文案）。';

      var enableBtn = document.createElement('button');
      enableBtn.type = 'button';
      enableBtn.setAttribute('data-action', 'enable-native');
      enableBtn.textContent = '开启官方中文';
      enableBtn.style.cssText = 'padding:6px 12px;border-radius:7px;border:none;background:#2563eb;color:#fff;cursor:pointer;font-size:12px;font-weight:500';
      enableBtn.onclick = function () {
        removePrompt();
        savePrefsAndMaybeLocale('enable', true);
      };

      var declineBtn = document.createElement('button');
      declineBtn.type = 'button';
      declineBtn.setAttribute('data-action', 'decline-native');
      declineBtn.textContent = '继续用插件汉化';
      declineBtn.style.cssText = 'padding:6px 12px;border-radius:7px;border:1px solid rgba(255,255,255,0.18);background:transparent;color:#e5e7eb;cursor:pointer;font-size:12px';
      declineBtn.onclick = function () {
        removePrompt();
        savePrefsAndMaybeLocale('decline', false);
      };

      actions.appendChild(enableBtn);
      actions.appendChild(declineBtn);
    }

    card.appendChild(header);
    card.appendChild(desc);
    card.appendChild(actions);
    document.body.appendChild(card);
    return card;
  };

  var evaluateMode = function () {
    var prev = activeMode;
    var next = computeMode();
    activeMode = next;
    if (isZhLang((document.documentElement && document.documentElement.getAttribute('lang')) || '')) {
      cancelPromptTimer();
      var existingPrompt = document.getElementById(PROMPT_ID);
      if (existingPrompt && existingPrompt.querySelector('[data-action="enable-native"]')) {
        removePrompt();
      }
    }
    if (prev !== next) {
      reconcileTrackedNodes();
      if (started && (next === 'full' || (prev === 'off' && next === 'supplement'))) {
        scan(document.documentElement);
      }
    }
    return activeMode;
  };

  var handleMendelInfo = function (info) {
    if (!info || typeof info !== 'object') return;
    mendelState.received = true;
    mendelState.nativeServerEnabled = !!info.nativeServerEnabled;
    mendelState.injected = !!info.injected;
    nativeI18nActive = !!(mendelState.nativeServerEnabled || mendelState.injected || prefs.nativeI18n === 'enable');
    evaluateMode();

    if (
      MAIN_HUB &&
      !mendelState.nativeServerEnabled &&
      !mendelState.injected &&
      prefs.nativeI18n === 'ask' &&
      !isZhLang((document.documentElement && document.documentElement.getAttribute('lang')) || '') &&
      promptTimer === null &&
      !document.getElementById(PROMPT_ID)
    ) {
      promptTimer = setTimeout(function () {
        promptTimer = null;
        if (prefs.nativeI18n === 'ask' && !mendelState.nativeServerEnabled && !isZhLang((document.documentElement && document.documentElement.getAttribute('lang')) || '')) {
          showNativeI18nPrompt(false);
        }
      }, 1200);
    }
  };

  if (MAIN_HUB && typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('message', function (ev) {
      if (!ev || (ev.source && ev.source !== window) || !ev.data || ev.data.__agyZhMendel !== MENDEL_TOKEN) return;
      handleMendelInfo(ev.data);
    });
  }

  document.addEventListener('keydown', function (e) {
    if (e.ctrlKey && e.altKey && e.shiftKey && (e.key === 'Z' || e.key === 'z' || e.code === 'KeyZ')) {
      e.preventDefault();
      copyMisses();
    } else if (MAIN_HUB && e.ctrlKey && e.altKey && e.shiftKey && (e.key === 'L' || e.key === 'l' || e.code === 'KeyL')) {
      e.preventDefault();
      showNativeI18nPrompt(true);
    }
  }, true);

  var langObserver = null;
  var started = false;
  var start = function () {
    if (started || !document.documentElement) return;
    started = true;
    activeMode = computeMode();
    if (activeMode !== 'off') scan(document.documentElement); // 含 <head><title>，document.title 一并翻译
    observer.observe(document.documentElement, {
      subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS
    });
    if (MAIN_HUB && !langObserver) {
      langObserver = new MutationObserver(function () {
        evaluateMode();
      });
      langObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
    }
  };

  try {
    Object.defineProperty(globalThis, '__AGY_ZH__', {
      configurable: true,
      value: {
        tr: tr,
        trFull: trFull,
        scan: scan,
        stats: stats,
        start: start,
        misses: misses,
        copyMisses: copyMisses,
        translateMenuItems: translateMenuItems,
        translateNotificationOptions: translateNotificationOptions,
        installIpcHook: installIpcHook,
        getMode: function () { return activeMode; },
        getPrefs: function () { return Object.assign({}, prefs); },
        getMendelState: function () { return Object.assign({}, mendelState); },
        evaluateMode: evaluateMode,
        handleMendelInfo: handleMendelInfo,
        openNativeI18nPrompt: function () { return showNativeI18nPrompt(true); },
        installMainWorldMendelHook: installMainWorldMendelHook,
        stop: function () {
          observer.disconnect();
          if (langObserver) langObserver.disconnect();
          cancelPromptTimer();
          started = false;
        },
        size: {
          exact: fullStore.exact.size,
          patterns: fullStore.pats.length,
          supplementExact: supStore.exact.size,
          supplementPatterns: supStore.pats.length
        }
      }
    });
  } catch (e) { /* 忽略 */ }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();
