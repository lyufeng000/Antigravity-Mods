// 将 language_server.exe 内嵌的官方 i18n/en.json 与 i18n/zh-CN.json 同步合并到 agy-zh-cn/i18n/zh-CN.json：
// 1. 不覆盖既有非空手工译文与 meta.manualAdditions；
// 2. 对官方新增已翻译词条按 glossary.md 与 lint.mjs 规则自动规范化后并入；
// 3. 输出官方已覆盖键列表 agy-zh-cn/i18n/official-covered.json 供离线兜底使用；
// 4. 输出官方未翻译且词典缺失的条目清单，便于逐条人工补译。
import fs from 'node:fs';
import path from 'node:path';
import { appInfo } from './lib/app.mjs';
import { defaultDictPath, defaultGlossaryPath, isEntry, parseArgs } from './lib/common.mjs';
import { lintDict, HARD_WORDS } from './lib/lint.mjs';
import { loadOfficialI18nEntries } from './lib/official-i18n.mjs';

const CJK = '\\u3400-\\u9fff\\uf900-\\ufaff';
const FW_PUNCT = '，。：；？！、（）「」『』【】《》“”‘’';

const PROTECTED_RE = /`[^`]+`|\{\d+\}|https?:\/\/\S+|(?:\/[a-z][\w-]*)/gi;

function protectSegments(text, fn) {
  const saved = [];
  const masked = text.replace(PROTECTED_RE, (m) => {
    const id = `\uE000${saved.length}\uE001`;
    saved.push(m);
    return id;
  });
  const out = fn(masked);
  return out.replace(/\uE000(\d+)\uE001/g, (_, idx) => saved[Number(idx)]);
}

function replaceTermIfInSource(zh, enLower, zhPattern, replacement, enKeywordRegex) {
  if (!enKeywordRegex.test(enLower)) return zh;
  return zh.replace(zhPattern, replacement);
}

/**
 * 将官方 zh-CN 译文规范化为符合 glossary.md 与 lint.mjs 规则的文本。
 */
export function normalizeOfficialZh(en, rawZh) {
  if (typeof rawZh !== 'string') return '';
  let zh = rawZh.trim();
  if (!zh) return '';
  const enLow = en.toLowerCase();

  // 1. 省略号规范化
  zh = zh.replace(/\.\.\./g, '…').replace(/……+/g, '…');

  // 2. 保护反引号/占位符/URL/斜杠命令，统一核心术语与禁用词
  zh = protectSegments(zh, (s) => {
    let t = s;
    t = t.replace(/子智能体|子代理/g, '子 Agent');
    t = t.replace(/智能体/g, 'Agent');
    t = t.replace(/工作树/g, 'Worktree');
    t = t.replace(/沙箱|沙盒/g, 'Sandbox');
    t = t.replace(/钩子/g, 'Hook');
    t = t.replace(/技能/g, 'Skill');
    t = t.replace(/制品|工件/g, '产物');
    t = t.replace(/令牌/g, 'Token');
    t = t.replace(/工作总结|演练/g, (m) => (/\bwalkthrough\b/.test(enLow) ? '工作总结' : m));

    if (/\bpin\b|\bpinned\b/.test(enLow)) {
      t = t.replace(/固定/g, '置顶');
    }
    if (/\bdisabled\b/.test(enLow)) {
      t = t.replace(/已停用/g, '已禁用');
    }
    if (/\bdisable\b/.test(enLow)) {
      t = t.replace(/停用/g, '禁用');
    }
    if (/\bpermission(s)?\b/.test(enLow)) {
      t = t.replace(/授权/g, '权限');
    }
    if (/\bcredit(s)?\b/.test(enLow)) {
      t = t.replace(/点数/g, '额度');
    }
    if (/\bedit\b/.test(enLow)) {
      t = t.replace(/修改/g, '编辑');
    }
    if (/\bbundle(s)?\b/.test(enLow) && !/\bdebug bundle\b|\bapp bundle\b/.test(enLow)) {
      t = t.replace(/组合包/g, '合集');
    }
    if (/\bnotebook(s)?\b/.test(enLow)) {
      t = t.replace(/Notebook/gi, '笔记本');
    }
    if (/\bsidebar\b/.test(enLow)) {
      t = t.replace(/边栏/g, '侧边栏');
    }
    if (/\bchat(s)?\b/.test(enLow) && !/\bgroup chat\b/.test(enLow)) {
      t = t.replace(/对话/g, '聊天');
    }
    if (/\bsplit\b/.test(enLow)) {
      t = t.replace(/分屏/g, '拆分');
    }
    if (/\bcollapse\b/.test(enLow)) {
      t = t.replace(/收起/g, '折叠');
    }
    if (/\breview\b/.test(enLow)) {
      t = t.replace(/检查|审阅|查看/g, '审查');
    }
    if (/\bside question\b/.test(enLow)) {
      t = t.replace(/支线提问|侧边提问/g, '旁问');
    }
    if (/\bamend(ed|ing)?\b/.test(enLow)) {
      t = t.replace(/修正/g, 'Amend');
    }
    if (/\bmachine\b/.test(enLow)) {
      t = t.replace(/本机/g, '此机器');
    }
    if (/\bconversation\b/.test(enLow) && !/\bsession\b/.test(enLow)) {
      t = t.replace(/会话/g, '对话');
    }
    if (/\bbranch(es)?\b/.test(enLow)) {
      t = t.replace(/分支/g, 'Branch');
    }
    if (/\bcommit(s|ted|ting)?\b/.test(enLow)) {
      t = t.replace(/提交/g, 'Commit');
    }
    if (/\bdiff(s)?\b/.test(enLow)) {
      t = t.replace(/差异/g, 'Diff');
    }
    if (/\btool(s)?\b/.test(enLow) && !/\bdevtools\b|\bdeveloper tools\b|\btoolset\b/.test(enLow)) {
      t = t.replace(/工具/g, 'Tool');
    }
    if (/\bprompt(s)?\b/.test(enLow) && !/\bcommand prompt\b|\bprompt for\b/.test(enLow)) {
      t = t.replace(/提示词/g, 'Prompt');
    }
    if (/\bsidecar\b/.test(enLow)) {
      t = t.replace(/边车/g, 'Sidecar');
    }
    if (/\bswarm\b/.test(enLow)) {
      t = t.replace(/蜂群|集群/g, 'Swarm');
    }
    if (/\bfork(s|ed|ing)?\b/.test(enLow)) {
      t = t.replace(/复刻|分叉/g, 'Fork');
    }
    if (/\btrajectory\b/.test(enLow)) {
      t = t.replace(/轨迹/g, 'Trajectory');
    }
    if (/\bpayload\b/.test(enLow)) {
      t = t.replace(/有效载荷|载荷/g, 'Payload');
    }
    if (/\brule(s)?\b/.test(enLow)) {
      t = t.replace(/规矩/g, '规则');
    }

    // 保留词首字母大写单数形式
    for (const kw of ['Agent', 'Subagent', 'Swarm', 'Token', 'Sidecar', 'Skill', 'Tool', 'Hook', 'Worktree', 'Branch', 'Commit', 'Diff', 'Fork', 'Sandbox', 'Prompt', 'Trajectory', 'Payload', 'Amend']) {
      if (new RegExp(`\\b${kw}(?:s|es)?\\b`, 'i').test(enLow)) {
        t = t.replace(new RegExp(`(?<![A-Za-z])${kw}(?:s|es)?(?![A-Za-z])`, 'gi'), kw);
      }
    }
    // 硬标识大小写对齐
    for (const hw of HARD_WORDS) {
      if (en.includes(hw)) {
        t = t.replace(new RegExp(`(?<![A-Za-z0-9])${hw}(?![A-Za-z0-9])`, 'gi'), hw);
      }
    }
    return t;
  });

  // 3. 排版规范：中英/数字/占位符加空格、全角标点清理
  zh = zh
    .replace(new RegExp(`([${CJK}])([A-Za-z0-9{])`, 'g'), '$1 $2')
    .replace(new RegExp(`([A-Za-z0-9}])([${CJK}])`, 'g'), '$1 $2')
    .replace(new RegExp(`[ \\t]+([${FW_PUNCT}])`, 'g'), '$1')
    .replace(new RegExp(`([${FW_PUNCT}])[ \\t]+`, 'g'), '$1')
    .replace(new RegExp(`([${CJK}])[ \\t]+([${CJK}])`, 'g'), '$1$2')
    .replace(new RegExp(`([${CJK}]),`, 'g'), '$1，')
    .replace(new RegExp(`,([${CJK}])`, 'g'), '，$1')
    .replace(new RegExp(`([${CJK}]):`, 'g'), '$1：')
    .replace(new RegExp(`:([${CJK}])`, 'g'), '：$1')
    .replace(new RegExp(`([${CJK}]);`, 'g'), '$1；')
    .replace(new RegExp(`([${CJK}])\\?`, 'g'), '$1？')
    .replace(new RegExp(`([${CJK}])!`, 'g'), '$1！');

  return zh.trim();
}

export function syncOfficialIntoDict(baseDict, officialData, glossaryMd, appVersion) {
  const next = structuredClone(baseDict ?? { meta: {}, exact: {}, patterns: {} });
  next.meta = next.meta && typeof next.meta === 'object' ? next.meta : {};
  next.exact = next.exact && typeof next.exact === 'object' ? next.exact : {};
  next.patterns = next.patterns && typeof next.patterns === 'object' ? next.patterns : {};

  const stats = {
    totalOfficial: officialData.entries.size,
    addedFromOfficial: 0,
    skippedExisting: 0,
    skippedLintError: 0,
    untranslatedMissing: [],
    lintRejected: [],
  };

  const singleLint = (en, zh, bucket) => {
    const tmp = { meta: { lintIgnore: [] }, exact: {}, patterns: {} };
    tmp[bucket][en] = zh;
    return lintDict(tmp, glossaryMd);
  };

  for (const [en, item] of officialData.entries) {
    const bucket = item.isPattern ? 'patterns' : 'exact';
    const other = item.isPattern ? 'exact' : 'patterns';
    const hasExisting = Object.hasOwn(next[bucket], en) || Object.hasOwn(next[other], en);

    if (hasExisting) {
      stats.skippedExisting++;
      continue;
    }

    if (item.officialTranslated) {
      const zh = normalizeOfficialZh(en, item.zh);
      if (!zh) {
        stats.untranslatedMissing.push({ en, officialZh: item.zh, isPattern: item.isPattern });
        continue;
      }
      const lr = singleLint(en, zh, bucket);
      if (lr.errors === 0) {
        next[bucket][en] = zh;
        stats.addedFromOfficial++;
      } else {
        stats.skippedLintError++;
        stats.lintRejected.push({
          en,
          zh,
          rawOfficialZh: item.zh,
          isPattern: item.isPattern,
          errors: lr.issues.filter((i) => i.level === 'error').map((i) => i.msg),
        });
      }
    } else {
      stats.untranslatedMissing.push({ en, officialZh: item.zh, isPattern: item.isPattern });
    }
  }

  if (appVersion && appVersion !== 'unknown') {
    next.meta.appVersion = appVersion;
  }

  const coveredKeys = [...officialData.coveredKeys].sort((a, b) => a.localeCompare(b));
  return { dict: next, coveredKeys, stats };
}

function main() {
  const args = parseArgs();
  const dictPath = path.resolve(args.opt('--dict', defaultDictPath()));
  const glossaryPath = path.resolve(args.opt('--glossary', defaultGlossaryPath()));
  const coveredOut = path.resolve(args.opt('--covered-out', path.join(path.dirname(dictPath), 'official-covered.json')));
  const reportOut = args.opt('--report-out', null);
  const dry = args.has('--dry-run');

  const officialData = loadOfficialI18nEntries();
  if (!officialData) {
    throw new Error('当前 language_server.exe 不包含官方 i18n/en.json 与 i18n/zh-CN.json');
  }
  const baseDict = JSON.parse(fs.readFileSync(dictPath, 'utf8'));
  const glossaryMd = fs.existsSync(glossaryPath) ? fs.readFileSync(glossaryPath, 'utf8') : '';
  const { version } = appInfo();

  const { dict, coveredKeys, stats } = syncOfficialIntoDict(baseDict, officialData, glossaryMd, version);
  const fullLint = lintDict(dict, glossaryMd);

  console.log(JSON.stringify({
    appVersion: version,
    ...stats,
    untranslatedMissingCount: stats.untranslatedMissing.length,
    lintRejectedCount: stats.lintRejected.length,
    coveredKeysCount: coveredKeys.length,
    fullLintErrors: fullLint.errors,
    fullLintWarnings: fullLint.warnings,
    totalExact: Object.keys(dict.exact).length,
    totalPatterns: Object.keys(dict.patterns).length,
  }, null, 2));

  if (reportOut) {
    const absReport = path.resolve(reportOut);
    fs.mkdirSync(path.dirname(absReport), { recursive: true });
    fs.writeFileSync(absReport, JSON.stringify({
      appVersion: version,
      untranslatedMissing: stats.untranslatedMissing,
      lintRejected: stats.lintRejected,
    }, null, 2) + '\n');
  }

  if (!dry) {
    fs.writeFileSync(dictPath, JSON.stringify(dict, null, 2) + '\n');
    fs.writeFileSync(coveredOut, JSON.stringify(coveredKeys) + '\n');
  }
}

if (isEntry(import.meta.url)) {
  main();
}
