import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import '../src/token-meter-main-ipc.js';

const api = globalThis.__AGY_TOKEN_METER_MAIN_API__;

const BASE = fs.existsSync('D:\\Data\\.temp') ? 'D:\\Data\\.temp\\agy-token-meter' : path.join(os.tmpdir(), 'agy-token-meter');
const ROOT = path.join(BASE, `main-ipc-test-${process.pid}`);
const BRAIN = path.join(ROOT, 'brain');
const CONVS = path.join(ROOT, 'conversations');

function encodeVarint(num) {
  const out = [];
  let n = num;
  while (n >= 0x80) {
    out.push((n & 0x7f) | 0x80);
    n = Math.floor(n / 128);
  }
  out.push(n);
  return Buffer.from(out);
}

function encodeLenField(fieldNum, payload) {
  const buf = Buffer.isBuffer(payload) ? payload : Buffer.from(payload, 'utf8');
  return Buffer.concat([encodeVarint(fieldNum * 8 + 2), encodeVarint(buf.length), buf]);
}

function buildGenMetadataBlob({ responseModel, uiName, reqModel }) {
  const f1Parts = [];
  if (responseModel) f1Parts.push(encodeLenField(19, responseModel));
  if (uiName) f1Parts.push(encodeLenField(21, uiName));
  const parts = [];
  if (f1Parts.length) parts.push(encodeLenField(1, Buffer.concat(f1Parts)));
  if (reqModel) parts.push(encodeLenField(3, encodeLenField(28, reqModel)));
  return Buffer.concat(parts);
}

function writeTranscript(convId, lines) {
  const dir = path.join(BRAIN, convId, '.system_generated', 'logs');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'transcript.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n') + '\n', 'utf8');
}

before(() => {
  fs.rmSync(ROOT, { recursive: true, force: true });
  fs.mkdirSync(BRAIN, { recursive: true });
  fs.mkdirSync(CONVS, { recursive: true });
});

after(() => {
  fs.rmSync(ROOT, { recursive: true, force: true });
});

test('增量解析、今日/本周时间窗与上下文规模统计准确', () => {
  // 固定当前时间：2026-11-18T10:00:00（本地时区周三）
  const nowMs = new Date(2026, 10, 18, 10, 0, 0).getTime();
  const todayIso = new Date(2026, 10, 18, 8, 30, 0).toISOString();
  const mondayIso = new Date(2026, 10, 16, 14, 0, 0).toISOString();
  const lastWeekIso = new Date(2026, 10, 10, 9, 0, 0).toISOString();

  writeTranscript('conv-a', [
    { step_index: 0, type: 'USER_INPUT', content: 'hi', created_at: mondayIso },
    { step_index: 1, type: 'PLANNER_RESPONSE', input_tokens: 1000, cache_read_tokens: 2000, output_tokens: 300, created_at: mondayIso },
    { step_index: 2, type: 'PLANNER_RESPONSE', input_tokens: 500, cache_read_tokens: 3000, output_tokens: 200, created_at: todayIso },
  ]);
  writeTranscript('conv-b', [
    { step_index: 1, type: 'PLANNER_RESPONSE', input_tokens: 4000, cache_read_tokens: 0, output_tokens: 500, created_at: lastWeekIso },
  ]);

  const tracker = api.createTokenTracker({ brainDir: BRAIN, nowFn: () => nowMs });
  assert.equal(tracker.scanAll(), true);
  assert.equal(tracker.scanAll(), false); // 未变动不重复读

  const snap1 = tracker.getSnapshot('conv-a');
  assert.equal(snap1.session.input, 1500);
  assert.equal(snap1.session.cacheRead, 5000);
  assert.equal(snap1.session.output, 500);
  assert.equal(snap1.session.total, 7000);
  assert.equal(snap1.session.steps, 2);
  assert.equal(snap1.session.turns, 1);
  assert.equal(snap1.session.lastContext, 3700);

  assert.equal(snap1.today.total, 3700);
  assert.equal(snap1.today.conversations, 1);
  assert.equal(snap1.week.total, 7000);
  assert.equal(snap1.week.conversations, 1);

  // 追加半行后补全，验证断点续读与防半行
  const tfA = path.join(BRAIN, 'conv-a', '.system_generated', 'logs', 'transcript.jsonl');
  const nextLine = JSON.stringify({
    step_index: 3,
    type: 'PLANNER_RESPONSE',
    input_tokens: 200,
    cache_read_tokens: 3800,
    output_tokens: 150,
    created_at: new Date(2026, 10, 18, 9, 55, 0).toISOString(),
  });
  fs.appendFileSync(tfA, nextLine.slice(0, 20), 'utf8');
  assert.equal(tracker.scanConversation('conv-a'), true);
  assert.equal(tracker.getSnapshot('conv-a').session.steps, 2);

  fs.appendFileSync(tfA, nextLine.slice(20) + '\n', 'utf8');
  assert.equal(tracker.scanConversation('conv-a'), true);
  const snap2 = tracker.getSnapshot('conv-a');
  assert.equal(snap2.session.steps, 3);
  assert.equal(snap2.session.total, 11150);
  assert.equal(snap2.session.lastContext, 4150);
  assert.equal(snap2.today.total, 7850);
});

test('extractConvIdFromWatchPath 仅识别 transcript.jsonl 相关变更', () => {
  assert.equal(api.extractConvIdFromWatchPath('abc-123\\.system_generated\\logs\\transcript.jsonl'), 'abc-123');
  assert.equal(api.extractConvIdFromWatchPath('abc-123/.system_generated/logs/transcript.jsonl'), 'abc-123');
  assert.equal(api.extractConvIdFromWatchPath('abc-123/scratch/foo.txt'), '');
  assert.equal(api.extractConvIdFromWatchPath(''), '');
});

test('classifyModelVariant 准确区分常规模型、白名单路由与灰度变体', () => {
  assert.equal(api.classifyModelVariant('gemini-4-neon', 'Gemini 4 Neon (High)', 'gemini-4-neon-high').isVariant, false);
  assert.equal(api.classifyModelVariant('gemini-4-neon', 'Gemini Neon (High)', '').isVariant, false);
  assert.equal(api.classifyModelVariant('gemini-4-helium', 'Gemini Helium (XHigh)', '').isVariant, false);
  assert.equal(api.classifyModelVariant('claude-opus-5-5-medium', 'Claude Opus 5.5 (Medium)', '').isVariant, false);
  assert.equal(api.classifyModelVariant('gemini-3.5-flash-lite', 'Gemini 3.5 Flash Lite', '').isVariant, false);
  assert.equal(api.classifyModelVariant('openai/gpt-6.2-sol:high', '', 'openai/gpt-6.2-sol:high').isVariant, false);
  assert.equal(api.classifyModelVariant('gemini-pro-orchestrator-neon', 'Orchestrator (Neon)', '').isVariant, false);
  assert.equal(api.classifyModelVariant('gemini-flash-worker-agy', 'Gemini 4 Hydrogen (Orchestrator)', '').isVariant, false);
  assert.equal(api.classifyModelVariant('gemini-4-hydrogen-tiered-high', 'Gemini 4 Hydrogen (High)', '').isVariant, false);
  assert.equal(api.classifyModelVariant('gemini-4-hydrogen-tiered-xhigh', 'Gemini 4 Hydrogen (XHigh)', '').isVariant, false);
  assert.equal(api.classifyModelVariant('gemini-3.8-flash-tiered', '', '').isVariant, false);

  assert.equal(api.classifyModelVariant('gemini-4-neon-b', 'Gemini 4 Neon (High)', '').isVariant, true);
  assert.equal(api.classifyModelVariant('gemini-4-neon-b', 'Gemini 4 Neon (High)', 'gemini-4-neon-high').isVariant, true);
  assert.equal(api.classifyModelVariant('gemini-4-neon-r', 'Gemini 4 Neon (XHigh)', 'gemini-4-neon-xhigh').isVariant, true);
  assert.equal(api.classifyModelVariant('gemini-4-neon-d', 'Gemini 4 Neon (Medium)', '').isVariant, true);
  assert.equal(api.classifyModelVariant('gemini-4-carbon-exp', 'Gemini 4 Carbon (High)', '').isVariant, true);
  assert.equal(api.classifyModelVariant('gemini-4-neon-r', '', '').isVariant, true);
});

test('只读解析 conversations/*.db gen_metadata 并正确缓存增量变更', () => {
  const convId = 'conv-var-db-1';
  const dbPath = path.join(CONVS, `${convId}.db`);
  const db = new DatabaseSync(dbPath);
  db.exec('CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB)');
  const ins = db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)');
  ins.run(0, buildGenMetadataBlob({ responseModel: 'gemini-4-neon-b', uiName: 'Gemini 4 Neon (High)', reqModel: '' }));
  ins.run(1, buildGenMetadataBlob({ responseModel: 'gemini-4-neon-b', uiName: 'Gemini 4 Neon (High)', reqModel: 'gemini-4-neon-high' }));
  db.close();

  const tracker = api.createTokenTracker({ brainDir: BRAIN, conversationsDir: CONVS });
  const snap1 = tracker.getSnapshot(convId);
  const info1 = snap1.activeModels[convId];
  assert.ok(info1);
  assert.equal(info1.source, 'db');
  assert.equal(info1.lastModel, 'gemini-4-neon-b');
  assert.equal(info1.lastIsVariant, true);
  assert.deepEqual(info1.variants, ['gemini-4-neon-b']);
  assert.equal(info1.models[0].count, 2);
  assert.equal(tracker.syncConvModelInfo(convId), false);

  // 追加一条恢复为常规模型的记录（确认变更检测和变体保留）
  const db2 = new DatabaseSync(dbPath);
  db2.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(
    2,
    buildGenMetadataBlob({ responseModel: 'gemini-4-neon', uiName: 'Gemini 4 Neon (High)', reqModel: 'gemini-4-neon-high' }),
  );
  db2.close();
  // 强制推进 mtime 防止同一毫秒文件系统缓存未变
  const future = new Date(Date.now() + 2000);
  fs.utimesSync(dbPath, future, future);

  assert.equal(tracker.syncConvModelInfo(convId), true);
  const info2 = tracker.getSnapshot(convId).activeModels[convId];
  assert.equal(info2.lastModel, 'gemini-4-neon');
  assert.equal(info2.lastIsVariant, false);
  assert.deepEqual(info2.variants, ['gemini-4-neon-b']);
  assert.equal(info2.models.length, 2);

  // 路径穿越 ID 不应抛出或读取任何文件
  assert.equal(tracker.syncConvModelInfo('../evil'), false);
});
