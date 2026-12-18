// 解析 language_server.exe 内嵌前端 ZIP 中的官方 i18n 词典（i18n/en.json 与 i18n/zh-CN.json）。
import { listWebAssets, readWebAsset } from './app.mjs';

const CJK_RE = /[\u3400-\u9fff]/;

/**
 * 将 Chrome i18n 消息条目中的 $PLACEHOLDER$ 与 $1/$2 转为 {0}/{1} 占位符模板。
 */
export function chromeMessageToTemplate(entry) {
  if (!entry || typeof entry.message !== 'string') return '';
  let msg = entry.message;
  const phs = entry.placeholders;
  if (phs && typeof phs === 'object') {
    const map = Object.create(null);
    for (const [k, v] of Object.entries(phs)) {
      const content = v && typeof v.content === 'string' ? v.content : '';
      const m = /^\$(\d+)$/.exec(content);
      map[k.toLowerCase()] = m ? `{${Number(m[1]) - 1}}` : content;
    }
    const keys = Object.keys(map).filter(Boolean).sort((a, b) => b.length - a.length);
    if (keys.length > 0) {
      const escaped = keys.map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
      const re = new RegExp(`\\$(?:\\$|(${escaped})\\$)`, 'gi');
      msg = msg.replace(re, (_all, k) => (k ? map[k.toLowerCase()] : '$'));
    }
  }
  msg = msg.replace(/\$\$|\$(\d+)/g, (_all, d) => (d ? `{${Number(d) - 1}}` : '$'));
  return msg.trim();
}

function findMatchingBrace(str, openIdx) {
  let depth = 0;
  for (let i = openIdx; i < str.length; i++) {
    const ch = str[i];
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function parseIcuTopLevel(msg) {
  if (typeof msg !== 'string' || !msg.startsWith('{') || !msg.endsWith('}')) return null;
  if (findMatchingBrace(msg, 0) !== msg.length - 1) return null;
  const inner = msg.slice(1, -1);
  const m = /^\s*([A-Za-z0-9_]+)\s*,\s*(plural|select|selectordinal)\s*,([\s\S]*)$/.exec(inner);
  if (!m) return null;
  const varName = m[1];
  const kind = m[2];
  let rest = m[3];
  const branches = new Map();
  let pos = 0;
  while (pos < rest.length) {
    while (pos < rest.length && /\s/.test(rest[pos])) pos++;
    if (pos >= rest.length) break;
    // Skip optional offset:N
    const offM = /^offset\s*:\s*-?\d+\s*/i.exec(rest.slice(pos));
    if (offM) {
      pos += offM[0].length;
      continue;
    }
    const keyM = /^(=?\w+)\s*\{/.exec(rest.slice(pos));
    if (!keyM) return null;
    const braceOpen = pos + keyM[0].length - 1;
    const braceClose = findMatchingBrace(rest, braceOpen);
    if (braceClose < 0) return null;
    branches.set(keyM[1], rest.slice(braceOpen + 1, braceClose));
    pos = braceClose + 1;
  }
  if (branches.size === 0) return null;
  return { varName, kind, branches };
}

function normalizeBranchPlaceholders(enText, zhText, countVarName) {
  const nameToIndex = new Map();
  let nextIdx = 0;
  const hasHash = /#/.test(enText) || (typeof zhText === 'string' && /#/.test(zhText));
  if (hasHash) {
    nameToIndex.set('__HASH__', 0);
    nextIdx = 1;
  }
  const mapVar = (name) => {
    if (!nameToIndex.has(name)) {
      nameToIndex.set(name, nextIdx++);
    }
    return `{${nameToIndex.get(name)}}`;
  };
  const convert = (text) => {
    if (typeof text !== 'string') return '';
    let out = text.replace(/#|\{([A-Za-z0-9_]+)\}/g, (all, name) => {
      if (all === '#') return hasHash ? '{0}' : '#';
      if (name === countVarName && hasHash) return '{0}';
      return mapVar(name);
    });
    return out.trim();
  };
  const enNorm = convert(enText);
  const zhNorm = typeof zhText === 'string' ? convert(zhText) : '';
  return { en: enNorm, zh: zhNorm };
}

/**
 * 展开 ICU plural/select 消息为可直接在 DOM 匹配的独立条目列表。
 * 非 ICU 消息直接返回单元素数组。
 */
export function expandIcuMessage(enMsg, zhMsg) {
  const parsedEn = parseIcuTopLevel(enMsg);
  if (!parsedEn) {
    const en = (enMsg ?? '').trim();
    const zh = typeof zhMsg === 'string' ? zhMsg.trim() : '';
    return en ? [{ en, zh, isPattern: /\{\d+\}/.test(en) }] : [];
  }
  const parsedZh = parseIcuTopLevel(zhMsg);
  const out = [];
  const seenEn = new Set();
  for (const [branchKey, enBranch] of parsedEn.branches) {
    let zhBranch = '';
    if (parsedZh) {
      zhBranch = parsedZh.branches.get(branchKey)
        ?? parsedZh.branches.get('other')
        ?? '';
    }
    const { en, zh } = normalizeBranchPlaceholders(enBranch, zhBranch, parsedEn.varName);
    if (!en || seenEn.has(en)) continue;
    seenEn.add(en);
    out.push({ en, zh, isPattern: /\{\d+\}/.test(en) });
  }
  return out;
}

/**
 * 从官方资源包读取并展开 i18n/en.json 与 i18n/zh-CN.json。
 * 若资源包中不含官方 i18n 文件（例如旧版客户端或测试环境），返回 null。
 */
export function loadOfficialI18nEntries({ readAsset = readWebAsset, listAssets = listWebAssets } = {}) {
  let assets;
  try {
    assets = listAssets();
  } catch {
    return null;
  }
  const assetSet = new Set(Array.isArray(assets) ? assets : []);
  if (!assetSet.has('i18n/en.json') || !assetSet.has('i18n/zh-CN.json')) {
    return null;
  }
  let enJson;
  let zhJson;
  try {
    enJson = JSON.parse(readAsset('i18n/en.json').toString('utf8'));
    zhJson = JSON.parse(readAsset('i18n/zh-CN.json').toString('utf8'));
  } catch {
    return null;
  }

  const entries = new Map();
  const coveredKeys = new Set();
  const untranslatedKeys = new Set();

  for (const id of Object.keys(enJson)) {
    const enTpl = chromeMessageToTemplate(enJson[id]);
    const zhTpl = zhJson[id] ? chromeMessageToTemplate(zhJson[id]) : '';
    if (!enTpl) continue;
    const expanded = expandIcuMessage(enTpl, zhTpl);
    for (const item of expanded) {
      const k = item.en.trim();
      if (!k) continue;
      const officialTranslated = Boolean(item.zh && item.zh !== k && CJK_RE.test(item.zh));
      const prev = entries.get(k);
      // 若同一英文文案对应多个 ID，只要任一已翻译就保留已翻译版本
      if (!prev || (!prev.officialTranslated && officialTranslated)) {
        entries.set(k, {
          en: k,
          zh: item.zh,
          isPattern: /\{\d+\}/.test(k),
          officialTranslated,
        });
      }
    }
  }

  for (const [k, item] of entries) {
    if (item.officialTranslated) {
      coveredKeys.add(k);
      untranslatedKeys.delete(k);
    } else {
      untranslatedKeys.add(k);
    }
  }

  return { entries, coveredKeys, untranslatedKeys };
}
