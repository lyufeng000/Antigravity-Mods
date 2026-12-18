// Antigravity 主进程（dist/main.js）中文汉化增强模块：
// 1. 捕获非主帧 plugin://（如 Swarm Sidecar 面板）及独立弹窗主帧 data:text/html（安装向导、SSH 交互/断线页、WSL 初始化页等），
//    惰性读取并注入 dist/preload.js 中的 /*AGY-ZH-BEGIN*/.../*AGY-ZH-END*/ 块。
// 2. 惰性解析同一份内联词典，运行时拦截 Electron 原生壳：
//    - Menu.buildFromTemplate / Menu.setApplicationMenu（顶部菜单栏、Dock 菜单、右键菜单，保留原菜单引用与 role/快捷键）
//    - Tray.prototype.setContextMenu / setToolTip / setTitle（系统托盘右键菜单与运行状态计数）
//    - dialog.showMessageBox* / showOpenDialog* / showSaveDialog* / showErrorBox（系统确认/提示/选择弹窗）
(function () {
  'use strict';

  var BEGIN_MARK = '/*AGY-ZH-BEGIN*/';
  var END_MARK = '/*AGY-ZH-END*/';
  var DICT_PREFIX = 'var DICT = ';

  function extractZhBlock(preloadSource, beginMark, endMark) {
    if (typeof preloadSource !== 'string' || !preloadSource) return null;
    var b = preloadSource.indexOf(beginMark);
    if (b < 0) return null;
    var e = preloadSource.indexOf(endMark, b + beginMark.length);
    if (e < 0) return null;
    return preloadSource.slice(b, e + endMark.length);
  }

  function extractDictFromBlock(block) {
    if (typeof block !== 'string' || !block) return null;
    var idx = block.indexOf(DICT_PREFIX);
    if (idx < 0) return null;
    var start = idx + DICT_PREFIX.length;
    if (block.charAt(start) !== '{') return null;
    var nl = block.indexOf('\n', start);
    var line = nl >= 0 ? block.slice(start, nl) : block.slice(start);
    line = line.replace(/\r$/, '').trim();
    if (line.charAt(line.length - 1) === ';') line = line.slice(0, -1).trim();
    try {
      var parsed = JSON.parse(line);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch (_) {
      return null;
    }
  }

  function escRe(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function numericSlotRe(key, to, part) {
    var esc = escRe(part);
    if (/^\{\d+\}\s+of\s+\{\d+\}$/.test(key)) return '(\\d+(?:[,.:]\\d+)*(?:[kKmM])?\\+?)';
    if (/^Up\s+\{\d+\}$/.test(key) && /^已运行\s*\{\d+\}$/.test(to)) return '([<>~]?\\d[^\\n.!?]{0,30})';
    if (new RegExp('第\\s*' + esc + '\\s*[轮步页张次个条项行]').test(to)) return '(\\d+(?:\\s*\\/\\s*\\d+)?\\+?)';
    if (new RegExp(esc + '\\s*(?:个(?!人|性)|条(?!件|目)|项(?!目)|处(?!理)|张(?!贴)|次(?!数)|轮|步|份|页(?!面)|行(?!为|业|程)|天(?!气)|小时|分钟|秒|周(?!期)|月(?!份)|年(?!份)|%)').test(to)) {
      return '([<>~]?\\d+(?:[,.:]\\d+)*(?:[kKmM])?\\+?)';
    }
    return null;
  }

  function mergeBucket(primary, secondary) {
    var out = {};
    var sources = [primary, secondary];
    for (var si = 0; si < sources.length; si++) {
      var obj = sources[si];
      if (!obj || typeof obj !== 'object') continue;
      for (var k in obj) {
        if (Object.prototype.hasOwnProperty.call(obj, k) && typeof obj[k] === 'string' && obj[k] !== '') {
          out[k] = obj[k];
        }
      }
    }
    return out;
  }

  function createShellTranslator(dict) {
    var exact = new Map();
    var src = mergeBucket(dict && dict.exact, dict && dict.supplementExact);
    for (var ek in src) {
      if (Object.prototype.hasOwnProperty.call(src, ek) && typeof src[ek] === 'string' && src[ek] !== '') {
        exact.set(ek.trim(), src[ek]);
      }
    }

    var pre = new Map();
    var suf = new Map();
    var gen = [];
    var pats = [];
    var psrc = mergeBucket(dict && dict.patterns, dict && dict.supplementPatterns);
    for (var pk in psrc) {
      if (!Object.prototype.hasOwnProperty.call(psrc, pk)) continue;
      var to = psrc[pk];
      if (typeof to !== 'string' || to === '') continue;
      var key = pk.trim();
      var litText = key.replace(/\{\d+\}/g, '');
      if (!/[A-Za-z]/.test(litText)) continue;
      var litLetters = (litText.match(/[A-Za-z]/g) || []).length;
      var litWords = (litText.match(/[A-Za-z]+/g) || []).length;
      var shortGuard = (litLetters <= 6 || (litWords === 1 && !/[()[\]"{},.:;!?#]/.test(litText))) && litText.indexOf(':') < 0;
      var maxCapWords = litLetters <= 4 ? 4 : 6;
      var parts = key.split(/(\{\d+\})/);
      var re = '^';
      var nums = [];
      var seen = {};
      var lit = 0;
      var opt = false;
      var guarded = [];
      for (var i = 0; i < parts.length; i++) {
        var part = parts[i];
        var ph = /^\{(\d+)\}$/.exec(part);
        if (ph) {
          if (i > 0 && /[A-Za-z]$/.test(parts[i - 1]) && !/^[A-Za-z]/.test(parts[i + 1] || '') && to.indexOf(part) < 0) {
            re += '(?:s|es|ies)?';
            opt = true;
            continue;
          }
          if (seen[ph[1]]) {
            re += '\\' + seen[ph[1]];
            continue;
          }
          nums.push(ph[1]);
          seen[ph[1]] = nums.length;
          var nre = numericSlotRe(key, to, part);
          if (nre) {
            re += nre;
          } else {
            re += '([\\s\\S]+?)';
            if (shortGuard) guarded.push(nums.length);
          }
        } else {
          re += escRe(part);
          lit += part.length;
        }
      }
      if (!nums.length && !opt) continue;
      pats.push({
        re: new RegExp(re + '$'),
        nums: nums,
        to: to,
        lit: lit,
        minLen: lit + nums.length,
        first: parts[0],
        last: parts[parts.length - 1],
        guarded: guarded,
        maxCapWords: maxCapWords,
      });
    }
    pats.sort(function (a, b) { return b.lit - a.lit; });
    for (var pi = 0; pi < pats.length; pi++) {
      var p = pats[pi];
      p.rank = pi;
      var bucket = null;
      var bk = '';
      if (p.first) { bucket = pre; bk = p.first[0]; }
      else if (p.last) { bucket = suf; bk = p.last[p.last.length - 1]; }
      if (!bucket) { gen.push(p); continue; }
      if (!bucket.has(bk)) bucket.set(bk, []);
      bucket.get(bk).push(p);
    }

    var cache = new Map();
    function matchPat(p, k) {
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
    }

    function trSingle(text, depth) {
      if (typeof text !== 'string') return null;
      var k = text.trim();
      if (!k || k.length > 600 || !/[A-Za-z]/.test(k)) return null;
      var hit = exact.get(k);
      if (hit) return text.replace(k, function () { return hit; });

      var cands = [];
      var a = pre.get(k[0]);
      var b = suf.get(k[k.length - 1]);
      if (a) for (var ai = 0; ai < a.length; ai++) cands.push(a[ai]);
      if (b) for (var bi = 0; bi < b.length; bi++) cands.push(b[bi]);
      for (var gi = 0; gi < gen.length; gi++) cands.push(gen[gi]);
      if (cands.length > 1) cands.sort(function (x, y) { return x.rank - y.rank; });

      for (var ci = 0; ci < cands.length; ci++) {
        var pat = cands[ci];
        if (k.length < pat.minLen) continue;
        var m = matchPat(pat, k);
        if (!m) continue;
        var vals = {};
        for (var vi = 0; vi < pat.nums.length; vi++) {
          var rawVal = m[vi + 1];
          var sub = depth < 1 ? trSingle(rawVal, depth + 1) : null;
          vals[pat.nums[vi]] = sub !== null ? sub : rawVal;
        }
        var out = pat.to.replace(/\{(\d+)\}/g, function (_, n) {
          return Object.prototype.hasOwnProperty.call(vals, n) ? vals[n] : '{' + n + '}';
        });
        return text.replace(k, function () { return out; });
      }
      return null;
    }

    function trText(text) {
      if (typeof text !== 'string' || !text || !/[A-Za-z]/.test(text)) return text;
      if (cache.has(text)) return cache.get(text);
      var res = trSingle(text, 0);
      // 多行文本（例如 dialog.showMessageBox 的多段 detail）：逐行尝试翻译
      if (res === null && text.indexOf('\n') >= 0) {
        var lines = text.split('\n');
        var changed = false;
        for (var i = 0; i < lines.length; i++) {
          var t = trSingle(lines[i], 0);
          if (t !== null) {
            lines[i] = t;
            changed = true;
          }
        }
        if (changed) res = lines.join('\n');
      }
      var finalVal = res !== null ? res : text;
      if (cache.size < 2000) cache.set(text, finalVal);
      return finalVal;
    }

    function trMenuLabel(label) {
      if (typeof label !== 'string' || !label || !/[A-Za-z]/.test(label)) return label;
      var direct = trSingle(label, 0);
      if (direct !== null) return direct;
      // 处理 Electron 菜单里的双 && 转义（如 "Deny && Stop"）
      if (label.indexOf('&&') >= 0) {
        var unesc = label.replace(/&&/g, '&');
        var hitUnesc = trSingle(unesc, 0);
        if (hitUnesc !== null) return hitUnesc.replace(/&/g, '&&');
      }
      // 处理 Windows 菜单助记符（如 "&File" -> "文件(&F)"）
      var mnemonic = null;
      var stripped = label.replace(/(^|[^&])&([A-Za-z])/g, function (_, preCh, keyCh) {
        if (!mnemonic) mnemonic = keyCh.toUpperCase();
        return preCh + keyCh;
      });
      if (mnemonic && stripped !== label) {
        var hitPlain = trSingle(stripped, 0);
        if (hitPlain !== null) {
          return hitPlain.indexOf('(&') >= 0 ? hitPlain : hitPlain + '(&' + mnemonic + ')';
        }
      }
      return label;
    }

    return {
      trText: trText,
      trMenuLabel: trMenuLabel,
      hasEntries: exact.size > 0 || pats.length > 0,
    };
  }

  function translateMenuTemplate(template, tr) {
    if (!Array.isArray(template) || !tr) return template;
    return template.map(function (item) {
      if (!item || typeof item !== 'object') return item;
      // 兼容 tray.js withSection([...head, ...menu.items]) 混入已有 MenuItem 实例的场景
      if (typeof item.commandId === 'number' || (item.submenu && Array.isArray(item.submenu.items))) {
        return menuItemsToTemplate([item], tr)[0] || item;
      }
      var copy = {};
      for (var k in item) {
        if (Object.prototype.hasOwnProperty.call(item, k)) copy[k] = item[k];
      }
      if (typeof copy.label === 'string') {
        var origLabel = copy.label;
        var nextLabel = tr.trMenuLabel(origLabel);
        copy.label = nextLabel;
        // 兼容 updater.js 依 menuItem.label 查表的点击逻辑
        if (copy.id === 'check-for-updates' && typeof copy.click === 'function' && nextLabel !== origLabel) {
          var origClick = copy.click;
          copy.click = function (mi, bw, ev) {
            var proxy = Object.create(mi || null);
            proxy.label = origLabel;
            return origClick.call(this, proxy, bw, ev);
          };
        }
      }
      if (typeof copy.sublabel === 'string') copy.sublabel = tr.trText(copy.sublabel);
      if (typeof copy.toolTip === 'string') copy.toolTip = tr.trText(copy.toolTip);
      if (Array.isArray(copy.submenu)) {
        copy.submenu = translateMenuTemplate(copy.submenu, tr);
      }
      return copy;
    });
  }

  function menuItemsToTemplate(items, tr) {
    if (!Array.isArray(items)) return [];
    var out = [];
    for (var i = 0; i < items.length; i++) {
      var item = items[i];
      if (!item || typeof item !== 'object') continue;
      if (item.type === 'separator') {
        out.push({ type: 'separator', visible: item.visible !== false });
        continue;
      }
      var tpl = {};
      if (item.id) tpl.id = item.id;
      if (item.type) tpl.type = item.type;
      var hasSubmenu = item.submenu && Array.isArray(item.submenu.items) && item.submenu.items.length > 0;
      // 顶层/子菜单容器不重复透传 role，防止 Electron 以默认 role 覆盖自定义 submenu
      if (item.role && !hasSubmenu) tpl.role = item.role;
      var origLabel = typeof item.label === 'string' ? item.label : '';
      if (origLabel) tpl.label = tr.trMenuLabel(origLabel);
      if (typeof item.sublabel === 'string' && item.sublabel) tpl.sublabel = tr.trText(item.sublabel);
      if (typeof item.toolTip === 'string' && item.toolTip) tpl.toolTip = tr.trText(item.toolTip);
      if (item.accelerator) tpl.accelerator = item.accelerator;
      if (item.icon) tpl.icon = item.icon;
      if (typeof item.enabled === 'boolean') tpl.enabled = item.enabled;
      if (typeof item.visible === 'boolean') tpl.visible = item.visible;
      if ((item.type === 'checkbox' || item.type === 'radio') && typeof item.checked === 'boolean') {
        tpl.checked = item.checked;
      }
      if (typeof item.registerAccelerator === 'boolean') tpl.registerAccelerator = item.registerAccelerator;
      if (typeof item.acceleratorWorksWhenHidden === 'boolean') {
        tpl.acceleratorWorksWhenHidden = item.acceleratorWorksWhenHidden;
      }
      if (hasSubmenu) {
        tpl.submenu = menuItemsToTemplate(item.submenu.items, tr);
      } else if (!item.role && typeof item.click === 'function') {
        if (item.id === 'check-for-updates' && origLabel && tpl.label !== origLabel) {
          (function (fn, enLbl) {
            tpl.click = function (mi, bw, ev) {
              var proxy = Object.create(mi || null);
              proxy.label = enLbl;
              return fn.call(this, proxy, bw, ev);
            };
          })(item.click, origLabel);
        } else {
          tpl.click = item.click;
        }
      }
      out.push(tpl);
    }
    return out;
  }

  function translateDialogOptions(opts, tr) {
    if (!opts || typeof opts !== 'object' || !tr) return opts;
    var copy = {};
    for (var k in opts) {
      if (Object.prototype.hasOwnProperty.call(opts, k)) copy[k] = opts[k];
    }
    if (typeof copy.title === 'string') copy.title = tr.trText(copy.title);
    if (typeof copy.message === 'string') copy.message = tr.trText(copy.message);
    if (typeof copy.detail === 'string') copy.detail = tr.trText(copy.detail);
    if (typeof copy.checkboxLabel === 'string') copy.checkboxLabel = tr.trText(copy.checkboxLabel);
    if (typeof copy.buttonLabel === 'string') copy.buttonLabel = tr.trText(copy.buttonLabel);
    if (Array.isArray(copy.buttons)) {
      copy.buttons = copy.buttons.map(function (b) {
        return typeof b === 'string' ? tr.trText(b) : b;
      });
    }
    return copy;
  }

  function patchMethod(target, key, makeWrapper) {
    if (!target || typeof target[key] !== 'function') return false;
    var orig = target[key];
    if (orig.__agyZhWrapped) return true;
    var wrapped = makeWrapper(orig);
    try {
      Object.defineProperty(wrapped, '__agyZhWrapped', { value: true });
    } catch (_) {}
    try {
      target[key] = wrapped;
      if (target[key] === wrapped) return true;
    } catch (_) {}
    try {
      Object.defineProperty(target, key, { value: wrapped, configurable: true, writable: true });
      return true;
    } catch (_) {
      return false;
    }
  }

  function installNativeShellTranslator(deps) {
    var d = deps || {};
    var electronMod = d.electron || null;
    if (!electronMod && typeof require === 'function') {
      try { electronMod = require('electron'); } catch (_) {}
    }
    var Menu = d.Menu || (electronMod && electronMod.Menu);
    var Tray = d.Tray || (electronMod && electronMod.Tray);
    var dialog = d.dialog || (electronMod && electronMod.dialog);
    var getTranslator = d.getTranslator;
    if (typeof getTranslator !== 'function') return false;

    var installedAny = false;
    var origBuildFromTemplate = Menu && typeof Menu.buildFromTemplate === 'function' ? Menu.buildFromTemplate : null;

    if (Menu && origBuildFromTemplate) {
      if (patchMethod(Menu, 'buildFromTemplate', function (orig) {
        origBuildFromTemplate = orig;
        return function (template) {
          try {
            var tr = getTranslator();
            if (tr && tr.hasEntries && Array.isArray(template)) {
              return orig.call(this, translateMenuTemplate(template, tr));
            }
          } catch (_) {}
          return orig.apply(this, arguments);
        };
      })) installedAny = true;

      if (patchMethod(Menu, 'setApplicationMenu', function (orig) {
        return function (menu) {
          try {
            var tr = getTranslator();
            if (menu && Array.isArray(menu.items) && tr && tr.hasEntries && origBuildFromTemplate) {
              var zhMenu = origBuildFromTemplate.call(Menu, menuItemsToTemplate(menu.items, tr));
              return orig.call(this, zhMenu);
            }
          } catch (_) {}
          return orig.apply(this, arguments);
        };
      })) installedAny = true;
    }

    if (Tray && Tray.prototype) {
      if (patchMethod(Tray.prototype, 'setContextMenu', function (orig) {
        return function (menu) {
          try {
            var tr = getTranslator();
            if (menu && Array.isArray(menu.items) && tr && tr.hasEntries && origBuildFromTemplate) {
              var zhMenu = origBuildFromTemplate.call(Menu, menuItemsToTemplate(menu.items, tr));
              return orig.call(this, zhMenu);
            }
          } catch (_) {}
          return orig.apply(this, arguments);
        };
      })) installedAny = true;

      if (patchMethod(Tray.prototype, 'setToolTip', function (orig) {
        return function (tip) {
          try {
            var tr = getTranslator();
            if (tr && tr.hasEntries && typeof tip === 'string') {
              return orig.call(this, tr.trText(tip));
            }
          } catch (_) {}
          return orig.apply(this, arguments);
        };
      })) installedAny = true;

      if (patchMethod(Tray.prototype, 'setTitle', function (orig) {
        return function (title) {
          try {
            var tr = getTranslator();
            if (tr && tr.hasEntries && typeof title === 'string') {
              var args = Array.prototype.slice.call(arguments);
              args[0] = tr.trText(title);
              return orig.apply(this, args);
            }
          } catch (_) {}
          return orig.apply(this, arguments);
        };
      })) installedAny = true;
    }

    if (dialog) {
      var optsMethods = [
        'showMessageBox', 'showMessageBoxSync',
        'showOpenDialog', 'showOpenDialogSync',
        'showSaveDialog', 'showSaveDialogSync',
      ];
      for (var i = 0; i < optsMethods.length; i++) {
        (function (methodName) {
          if (patchMethod(dialog, methodName, function (orig) {
            return function () {
              try {
                var tr = getTranslator();
                if (tr && tr.hasEntries && arguments.length > 0) {
                  var args = Array.prototype.slice.call(arguments);
                  // Electron 签名：(options) 或 (browserWindow, options)
                  var optIdx = args.length >= 2 && args[1] && typeof args[1] === 'object' ? 1 : 0;
                  if (args[optIdx] && typeof args[optIdx] === 'object') {
                    args[optIdx] = translateDialogOptions(args[optIdx], tr);
                    return orig.apply(this, args);
                  }
                }
              } catch (_) {}
              return orig.apply(this, arguments);
            };
          })) installedAny = true;
        })(optsMethods[i]);
      }

      if (patchMethod(dialog, 'showErrorBox', function (orig) {
        return function (title, content) {
          try {
            var tr = getTranslator();
            if (tr && tr.hasEntries) {
              return orig.call(
                this,
                typeof title === 'string' ? tr.trText(title) : title,
                typeof content === 'string' ? tr.trText(content) : content
              );
            }
          } catch (_) {}
          return orig.apply(this, arguments);
        };
      })) installedAny = true;
    }

    return installedAny;
  }

  function resolveSubFrame(wc, webFrameMain, processId, routingId) {
    if (webFrameMain && typeof webFrameMain.fromId === 'function') {
      try {
        var found = webFrameMain.fromId(processId, routingId);
        if (found) return found;
      } catch (_) {}
    }
    try {
      var list = wc && wc.mainFrame && Array.isArray(wc.mainFrame.framesInSubtree)
        ? wc.mainFrame.framesInSubtree
        : null;
      if (list) {
        for (var i = 0; i < list.length; i++) {
          var f = list[i];
          if (f && f.processId === processId && f.routingId === routingId) return f;
        }
      }
    } catch (_) {}
    return null;
  }

  var VALID_NATIVE_I18N = { ask: true, enable: true, decline: true };

  function normalizePrefs(raw) {
    var src = raw && typeof raw === 'object' ? raw : {};
    var nativeI18n = typeof src.nativeI18n === 'string' && VALID_NATIVE_I18N[src.nativeI18n]
      ? src.nativeI18n
      : 'decline';
    return { nativeI18n: nativeI18n };
  }

  function resolvePrefsFile(deps) {
    var d = deps || {};
    if (typeof d.prefsFile === 'string' && d.prefsFile) return d.prefsFile;
    try {
      var electronMod = d.electron || (typeof require === 'function' ? require('electron') : null);
      var app = d.app || (electronMod && electronMod.app);
      if (app && typeof app.getPath === 'function' && typeof require === 'function') {
        var path = require('path');
        return path.join(app.getPath('userData'), 'agy-zh-prefs.json');
      }
    } catch (_) {}
    return null;
  }

  function installPrefsIpc(deps) {
    var d = deps || {};
    var electronMod = d.electron || null;
    if (!electronMod && typeof require === 'function') {
      try { electronMod = require('electron'); } catch (_) {}
    }
    var ipcMain = d.ipcMain || (electronMod && electronMod.ipcMain);
    if (!ipcMain) return false;

    var fsMod = d.fs || (typeof require === 'function' ? require('fs') : null);
    var pathMod = d.path || (typeof require === 'function' ? require('path') : null);
    var prefsFile = resolvePrefsFile(d);

    function readPrefs() {
      try {
        if (!prefsFile || !fsMod || !fsMod.existsSync(prefsFile)) return normalizePrefs(null);
        var txt = fsMod.readFileSync(prefsFile, 'utf8');
        return normalizePrefs(JSON.parse(txt));
      } catch (_) {
        return normalizePrefs(null);
      }
    }

    function writePrefs(patch) {
      var cur = readPrefs();
      var next = normalizePrefs(Object.assign({}, cur, patch && typeof patch === 'object' ? patch : {}));
      if (prefsFile && fsMod) {
        try {
          if (pathMod) fsMod.mkdirSync(pathMod.dirname(prefsFile), { recursive: true });
          var tmp = prefsFile + '.' + process.pid + '.tmp';
          fsMod.writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', 'utf8');
          fsMod.renameSync(tmp, prefsFile);
        } catch (_) {}
      }
      return next;
    }

    if (typeof ipcMain.removeAllListeners === 'function') {
      try { ipcMain.removeAllListeners('agy-zh:get-prefs-sync'); } catch (_) {}
    }
    if (typeof ipcMain.removeHandler === 'function') {
      try { ipcMain.removeHandler('agy-zh:set-prefs'); } catch (_) {}
    }
    if (typeof ipcMain.on === 'function') {
      ipcMain.on('agy-zh:get-prefs-sync', function (ev) {
        if (ev) ev.returnValue = readPrefs();
      });
    }
    if (typeof ipcMain.handle === 'function') {
      ipcMain.handle('agy-zh:set-prefs', function (_ev, patch) {
        return writePrefs(patch);
      });
    }
    return true;
  }

  function installSidecarTranslator(deps) {
    var d = deps || {};
    var electronMod = d.electron || null;
    if (!electronMod && typeof require === 'function') {
      try { electronMod = require('electron'); } catch (_) {}
    }
    var app = d.app || (electronMod && electronMod.app);
    var webContents = d.webContents || (electronMod && electronMod.webContents);
    var webFrameMain = d.webFrameMain || (electronMod && electronMod.webFrameMain);
    if (!app || typeof app.on !== 'function') return false;

    var readPreload = d.readPreload;
    if (typeof readPreload !== 'function') {
      readPreload = function () {
        if (typeof require !== 'function' || typeof __dirname === 'undefined') return '';
        var fs = require('fs');
        var path = require('path');
        return fs.readFileSync(path.join(__dirname, 'preload.js'), 'utf8');
      };
    }

    var cachedBlock = null;
    var getBlock = function () {
      if (cachedBlock !== null) return cachedBlock;
      try {
        var extracted = extractZhBlock(readPreload(), BEGIN_MARK, END_MARK);
        if (extracted) cachedBlock = extracted;
        return extracted || '';
      } catch (_) {
        return '';
      }
    };

    var cachedTranslator = null;
    var getTranslator = function () {
      if (cachedTranslator !== null) return cachedTranslator;
      try {
        var dict = extractDictFromBlock(getBlock());
        cachedTranslator = createShellTranslator(dict || {});
        return cachedTranslator;
      } catch (_) {
        cachedTranslator = createShellTranslator({});
        return cachedTranslator;
      }
    };

    var attached = new WeakSet();
    var attachWebContents = function (wc) {
      if (!wc || typeof wc.on !== 'function' || attached.has(wc)) return;
      attached.add(wc);
      wc.on('did-frame-finish-load', function (_ev, isMainFrame, frameProcessId, frameRoutingId) {
        try {
          if (typeof wc.isDestroyed === 'function' && wc.isDestroyed()) return;
          var frame = resolveSubFrame(wc, webFrameMain, frameProcessId, frameRoutingId);
          if (!frame && isMainFrame && wc.mainFrame) frame = wc.mainFrame;
          if (!frame) return;
          if (typeof frame.isDestroyed === 'function' && frame.isDestroyed()) return;
          var url = typeof frame.url === 'string' ? frame.url : '';
          var allow = false;
          if (!isMainFrame && url.startsWith('plugin://')) {
            allow = true;
          } else if (isMainFrame && url.startsWith('data:text/html')) {
            // 仅对独立原生弹窗 BrowserWindow/WebContentsView 注入，避免误触内嵌 webview
            var wcType = typeof wc.getType === 'function' ? wc.getType() : '';
            if (wcType !== 'webview') allow = true;
          }
          if (!allow) return;
          var block = getBlock();
          if (!block) return;
          if (typeof frame.executeJavaScript === 'function') {
            Promise.resolve(frame.executeJavaScript(block, false)).catch(function () {});
          } else if (isMainFrame && typeof wc.executeJavaScript === 'function') {
            Promise.resolve(wc.executeJavaScript(block, false)).catch(function () {});
          }
        } catch (_) {}
      });
    };

    app.on('web-contents-created', function (_ev, wc) {
      attachWebContents(wc);
    });

    if (webContents && typeof webContents.getAllWebContents === 'function') {
      try {
        var existing = webContents.getAllWebContents();
        if (Array.isArray(existing)) {
          for (var i = 0; i < existing.length; i++) attachWebContents(existing[i]);
        }
      } catch (_) {}
    }

    installNativeShellTranslator({
      electron: electronMod,
      Menu: d.Menu,
      Tray: d.Tray,
      dialog: d.dialog,
      getTranslator: getTranslator,
    });

    installPrefsIpc({
      electron: electronMod,
      app: app,
      ipcMain: d.ipcMain,
      prefsFile: d.prefsFile,
      fs: d.fs,
      path: d.path,
    });

    return true;
  }

  try {
    Object.defineProperty(globalThis, '__AGY_ZH_SIDECAR__', {
      configurable: true,
      value: {
        installSidecarTranslator: installSidecarTranslator,
        installNativeShellTranslator: installNativeShellTranslator,
        installPrefsIpc: installPrefsIpc,
        normalizePrefs: normalizePrefs,
        extractZhBlock: extractZhBlock,
        extractDictFromBlock: extractDictFromBlock,
        createShellTranslator: createShellTranslator,
        translateMenuTemplate: translateMenuTemplate,
        translateDialogOptions: translateDialogOptions,
      },
    });
  } catch (_) {}

  if (!globalThis.__AGY_ZH_SIDECAR_INSTALLED__) {
    if (installSidecarTranslator()) {
      globalThis.__AGY_ZH_SIDECAR_INSTALLED__ = true;
    }
  }
})();
