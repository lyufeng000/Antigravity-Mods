// Antigravity 输入框右上角 Starlight Neko（哈基米）实时跟随 Q 版挂件（运行在 dist/preload.js 沙箱）
// 通过定位 [data-testid="agent-input-box"] 卡片顶边 + ResizeObserver 实时贴合，免疫多行/贴图遮挡与强对比度壁纸遮罩。
(function () {
  'use strict';

  var g = typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null);
  if (!g || !g.document || g.__AGY_STARLIGHT_NEKO_BOOTED__) return;
  if (g.top && g.self && g.top !== g.self) return;

  function isSshRemoteWindow(winObj) {
    var proc = (winObj && winObj.process) || (typeof process !== 'undefined' ? process : null);
    var argv = proc && Array.isArray(proc.argv) ? proc.argv : null;
    if (!argv) return false;
    var prefix = '--agy-backend=';
    for (var i = 0; i < argv.length; i++) {
      var arg = argv[i];
      if (typeof arg === 'string' && arg.indexOf(prefix) === 0) {
        if (arg.slice(prefix.length) === 'ssh') return true;
      }
    }
    return false;
  }

  if (isSshRemoteWindow(g)) return;

  var loc = g.location;
  if (loc && loc.protocol && loc.hostname) {
    var isLocalHub = /^https?:$/.test(loc.protocol) && (loc.hostname === '127.0.0.1' || loc.hostname === 'localhost');
    var isTestHost = loc.protocol === 'about:' || loc.hostname === 'example.com' || loc.hostname === 'jsdom.local';
    if (!isLocalHub && !isTestHost) return;
  }

  Object.defineProperty(g, '__AGY_STARLIGHT_NEKO_BOOTED__', { value: true });

  var PET_ATTR = 'data-agy-starlight-neko';
  var STYLE_ID = 'agy-starlight-neko-style';
  var PET_WIDTH = 152;
  var PET_HEIGHT = 127;
  // 长发水平平切线距图片底端约 12px，向下重叠 12px 可让发尾紧贴顶边且双爪与袖口自然搭在边框前
  var PAW_OVERHANG = 12;
  var RIGHT_INSET = 22;

  // 打包期由 patcher 替换为真实内联 data:image/webp;base64,... 字符串
  var CHIBI_DATA_URI = /*__AGY_STARLIGHT_NEKO_DATA_URI__*/ '';

  var hostEl = null;
  var lastFingerprint = '';
  var rafScheduled = false;
  var resizeObserver = null;
  var observedBox = null;
  var observedCard = null;
  var domObserver = null;

  function ensureStyles() {
    var doc = g.document;
    if (!doc || doc.getElementById(STYLE_ID)) return;
    var style = doc.createElement('style');
    style.id = STYLE_ID;
    style.setAttribute('data-agy-zh-skip', '1');
    style.textContent = [
      '.agy-sn-pet{',
      '  position:fixed;left:0;top:0;width:' + PET_WIDTH + 'px;height:' + PET_HEIGHT + 'px;',
      '  pointer-events:none;user-select:none;-webkit-user-select:none;',
      '  z-index:15;display:none;will-change:transform;',
      '  transform-origin:bottom center;',
      '}',
      '.agy-sn-img{',
      '  display:block;width:100%;height:100%;object-fit:contain;',
      '  opacity:1 !important;filter:drop-shadow(0 2px 4px rgba(0,0,0,0.72));',
      '}',
      '.agy-sn-stars{',
      '  position:absolute;inset:-14px -18px 0 -14px;width:calc(100% + 32px);height:calc(100% + 14px);',
      '  overflow:visible;pointer-events:none;',
      '}',
      '.agy-sn-tw1{transform-box:fill-box;transform-origin:center;animation:agySnTwA 4.2s ease-in-out infinite;}',
      '.agy-sn-tw2{transform-box:fill-box;transform-origin:center;animation:agySnTwB 5.4s ease-in-out 1.1s infinite;}',
      '.agy-sn-tw3{transform-box:fill-box;transform-origin:center;animation:agySnTwA 4.8s ease-in-out 2.2s infinite;}',
      '.agy-sn-tw4{transform-box:fill-box;transform-origin:center;animation:agySnTwB 6.0s ease-in-out 0.6s infinite;}',
      '@keyframes agySnTwA{',
      '  0%,100%{opacity:0.74;transform:scale(0.88) translateY(0px);}',
      '  50%{opacity:1;transform:scale(1.08) translateY(-2.5px);}',
      '}',
      '@keyframes agySnTwB{',
      '  0%,100%{opacity:0.62;transform:scale(0.84) translateY(0px);}',
      '  50%{opacity:1;transform:scale(1.06) translateY(-2px);}',
      '}',
      '@media (prefers-reduced-motion: reduce){',
      '  .agy-sn-tw1,.agy-sn-tw2,.agy-sn-tw3,.agy-sn-tw4{animation:none;opacity:0.95;}',
      '}',
    ].join('\n');
    (doc.head || doc.documentElement).appendChild(style);
  }

  function createStarsSvg(doc) {
    var NS = 'http://www.w3.org/2000/svg';
    function el(tag, attrs) {
      var node = doc.createElementNS(NS, tag);
      if (attrs) {
        var ks = Object.keys(attrs);
        for (var i = 0; i < ks.length; i++) node.setAttribute(ks[i], String(attrs[ks[i]]));
      }
      return node;
    }

    var svg = el('svg', { class: 'agy-sn-stars', viewBox: '0 0 184 141', 'aria-hidden': 'true' });
    var defs = el('defs');

    var gA = el('linearGradient', { id: 'agySnGradA', x1: '0%', y1: '0%', x2: '100%', y2: '100%' });
    gA.appendChild(el('stop', { offset: '0%', 'stop-color': '#96F0FF' }));
    gA.appendChild(el('stop', { offset: '52%', 'stop-color': '#A89AFF' }));
    gA.appendChild(el('stop', { offset: '100%', 'stop-color': '#FFACEC' }));

    var gB = el('linearGradient', { id: 'agySnGradB', x1: '0%', y1: '100%', x2: '100%', y2: '0%' });
    gB.appendChild(el('stop', { offset: '0%', 'stop-color': '#FFD468' }));
    gB.appendChild(el('stop', { offset: '55%', 'stop-color': '#FFF5CC' }));
    gB.appendChild(el('stop', { offset: '100%', 'stop-color': '#A8ECFF' }));

    defs.appendChild(gA);
    defs.appendChild(gB);
    svg.appendChild(defs);

    var s1 = el('g', { class: 'agy-sn-tw1' });
    s1.appendChild(el('path', {
      d: 'M28 40 L31.2 49 L40 52 L31.2 55 L28 64 L24.8 55 L16 52 L24.8 49 Z',
      fill: 'url(#agySnGradA)', stroke: '#FFE08A', 'stroke-width': '0.95', 'stroke-linejoin': 'round',
    }));
    var s2 = el('g', { class: 'agy-sn-tw2' });
    s2.appendChild(el('path', {
      d: 'M158 18 L160.4 24.8 L167 27 L160.4 29.2 L158 36 L155.6 29.2 L149 27 L155.6 24.8 Z',
      fill: 'url(#agySnGradB)', stroke: '#FFF4C8', 'stroke-width': '0.75', 'stroke-linejoin': 'round',
    }));
    var s3 = el('g', { class: 'agy-sn-tw3' });
    s3.appendChild(el('path', {
      d: 'M172 58 L173.6 62.6 L178 64 L173.6 65.4 L172 70 L170.4 65.4 L166 64 L170.4 62.6 Z',
      fill: 'url(#agySnGradA)', stroke: '#FFE08A', 'stroke-width': '0.65', 'stroke-linejoin': 'round',
    }));
    var s4 = el('g', { class: 'agy-sn-tw4' });
    s4.appendChild(el('circle', { cx: '10', cy: '86', r: '2.1', fill: '#F0B4FF' }));
    s4.appendChild(el('circle', { cx: '46', cy: '22', r: '1.7', fill: '#8CE6FF' }));
    s4.appendChild(el('circle', { cx: '146', cy: '10', r: '1.6', fill: '#FFD468' }));

    svg.appendChild(s1);
    svg.appendChild(s2);
    svg.appendChild(s3);
    svg.appendChild(s4);
    return svg;
  }

  function ensureHost() {
    var doc = g.document;
    if (!doc || !doc.body) return null;
    if (hostEl && hostEl.isConnected) return hostEl;

    var existing = doc.querySelector('[' + PET_ATTR + '="1"]');
    if (existing) {
      hostEl = existing;
      return hostEl;
    }

    var wrap = doc.createElement('div');
    wrap.className = 'agy-sn-pet';
    wrap.setAttribute(PET_ATTR, '1');
    wrap.setAttribute('data-agy-zh-skip', '1');
    wrap.setAttribute('aria-hidden', 'true');

    var img = doc.createElement('img');
    img.className = 'agy-sn-img';
    img.setAttribute('alt', '');
    img.setAttribute('draggable', 'false');
    if (CHIBI_DATA_URI) img.src = CHIBI_DATA_URI;

    wrap.appendChild(img);
    wrap.appendChild(createStarsSvg(doc));
    doc.body.appendChild(wrap);
    hostEl = wrap;
    return hostEl;
  }

  function isElementVisible(el) {
    if (!el || !el.isConnected) return false;
    var rect = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
    if (!rect || rect.width < 120 || rect.height < 28) return false;
    var vw = g.innerWidth || 1920;
    var vh = g.innerHeight || 1080;
    if (rect.bottom <= 0 || rect.top >= vh || rect.right <= 0 || rect.left >= vw) return false;
    if (typeof g.getComputedStyle === 'function') {
      try {
        var cs = g.getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden' || (cs.opacity !== '' && Number(cs.opacity) === 0)) return false;
      } catch (_) {}
    }
    return true;
  }

  function findActiveInputBox() {
    var doc = g.document;
    if (!doc || !doc.querySelectorAll) return null;
    var boxes = doc.querySelectorAll('[data-testid="agent-input-box"]');
    var best = null;
    var bestArea = 0;
    for (var i = 0; i < boxes.length; i++) {
      var box = boxes[i];
      if (!isElementVisible(box)) continue;
      var r = box.getBoundingClientRect();
      var area = r.width * r.height;
      if (area >= bestArea) {
        bestArea = area;
        best = box;
      }
    }
    return best;
  }

  function findComposerCard(box) {
    if (!box) return null;
    var boxRect = box.getBoundingClientRect();
    var editor = box.querySelector('textarea, [contenteditable="true"], [role="textbox"]');
    var candidate = null;
    var cur = editor;
    while (cur && cur !== box && cur.parentElement) {
      var r = cur.getBoundingClientRect ? cur.getBoundingClientRect() : null;
      if (r && r.width >= boxRect.width * 0.75 && r.height >= 28) {
        var hasFrame = false;
        if (typeof g.getComputedStyle === 'function') {
          try {
            var cs = g.getComputedStyle(cur);
            var bw = parseFloat(cs.borderTopWidth) || 0;
            var br = parseFloat(cs.borderTopLeftRadius) || 0;
            if (bw > 0 || br >= 6) hasFrame = true;
          } catch (_) {}
        }
        if (hasFrame) candidate = cur;
      }
      cur = cur.parentElement;
    }
    return candidate || box;
  }

  function bindResizeObserver(box, card) {
    if (typeof g.ResizeObserver !== 'function') return;
    if (observedBox === box && observedCard === card) return;
    if (!resizeObserver) {
      resizeObserver = new g.ResizeObserver(function () {
        scheduleSync();
      });
    }
    try {
      resizeObserver.disconnect();
      if (box) resizeObserver.observe(box);
      if (card && card !== box) resizeObserver.observe(card);
      if (g.document && g.document.body) resizeObserver.observe(g.document.body);
    } catch (_) {}
    observedBox = box;
    observedCard = card;
  }

  function syncPosition() {
    ensureStyles();
    var host = ensureHost();
    if (!host) return;

    var box = findActiveInputBox();
    if (!box) {
      bindResizeObserver(null, null);
      if (lastFingerprint !== 'hidden') {
        host.style.display = 'none';
        lastFingerprint = 'hidden';
      }
      return;
    }

    var card = findComposerCard(box);
    bindResizeObserver(box, card);

    var rect = card.getBoundingClientRect();
    // 顶部空间不足（例如被极小窗口压缩到顶栏下方）时自动隐藏避免遮挡标题栏
    if (rect.width < 120 || rect.height < 28 || rect.top < 64) {
      if (lastFingerprint !== 'hidden') {
        host.style.display = 'none';
        lastFingerprint = 'hidden';
      }
      return;
    }

    var left = Math.round(Math.max(rect.left + 8, rect.right - PET_WIDTH - RIGHT_INSET));
    var top = Math.round(rect.top - (PET_HEIGHT - PAW_OVERHANG));
    var fp = left + ',' + top + ',1';
    if (fp === lastFingerprint) return;

    host.style.display = 'block';
    host.style.transform = 'translate3d(' + left + 'px,' + top + 'px,0)';
    lastFingerprint = fp;
  }

  function scheduleSync() {
    if (rafScheduled) return;
    rafScheduled = true;
    var run = function () {
      rafScheduled = false;
      syncPosition();
    };
    if (typeof g.requestAnimationFrame === 'function') g.requestAnimationFrame(run);
    else g.setTimeout(run, 16);
  }

  function startObservers() {
    var doc = g.document;
    if (doc.documentElement && typeof g.MutationObserver === 'function' && !domObserver) {
      domObserver = new g.MutationObserver(function () {
        scheduleSync();
      });
      domObserver.observe(doc.documentElement, { childList: true, subtree: true });
    }
    g.addEventListener('resize', scheduleSync, { passive: true });
    g.addEventListener('scroll', scheduleSync, { passive: true, capture: true });
  }

  var api = {
    PET_ATTR: PET_ATTR,
    STYLE_ID: STYLE_ID,
    PET_WIDTH: PET_WIDTH,
    PET_HEIGHT: PET_HEIGHT,
    PAW_OVERHANG: PAW_OVERHANG,
    RIGHT_INSET: RIGHT_INSET,
    syncPosition: syncPosition,
    findActiveInputBox: findActiveInputBox,
    findComposerCard: findComposerCard,
  };

  Object.defineProperty(g, '__AGY_STARLIGHT_NEKO_API__', {
    value: api,
    configurable: true,
  });

  if (
    typeof module === 'object' &&
    module &&
    module.exports &&
    typeof module.exports === 'object' &&
    Object.keys(module.exports).length === 0
  ) {
    module.exports = api;
  }

  if (g.document.readyState === 'loading') {
    g.document.addEventListener('DOMContentLoaded', function () {
      startObservers();
      syncPosition();
    }, { once: true });
  } else {
    startObservers();
    syncPosition();
  }
})();
