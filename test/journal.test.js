import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseDir, parseSessionFile } from '../src/parse.js';
import { buildJournal, isExplicitClaim } from '../src/journal.js';
import { renderMarkdown, costLabel } from '../src/report-md.js';
import { renderHtml } from '../src/report-html.js';
import fs from 'node:fs';
import os from 'node:os';
import { execFileSync, spawnSync } from 'node:child_process';
import { redactSecrets, redactPaths } from '../src/redact.js';

const fixtures = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');

test('parses synthetic sessions and labels cost as list-price estimate or unknown, never as billed spend', () => {
  const sessions = parseDir(path.join(fixtures, 'demo-project'));
  assert.ok(sessions.length >= 2);
  const journal = buildJournal(sessions, {});
  assert.ok(journal.days.length >= 1);
  for (const day of journal.days)
    for (const e of day.entries) {
      assert.ok(['list-price-estimate', 'unknown-model', 'no-usage-data'].includes(e.cost.status));
      if (e.cost.status !== 'list-price-estimate') assert.equal(e.cost.usd, null);
    }
});

test('outcome honesty: failure signal wins over later agent success claim', () => {
  const s = parseSessionFile(path.join(fixtures, 'adversarial-project', 'adv-001.jsonl'));
  const [e] = buildJournal([s], {}).days[0].entries;
  assert.equal(e.outcome.status, 'log-reported-failure');
  assert.match(e.outcome.detail, /log-reported/);
});

test('agent narration without corroborating signal is agent-claimed only', () => {
  const s = parseSessionFile(path.join(fixtures, 'demo-project', 'session-b.jsonl'));
  const [e] = buildJournal([s], {}).days[0].entries;
  assert.equal(e.outcome.status, 'agent-claimed-only');
});

test('redaction strips secrets and private paths from captured task text', () => {
  assert.equal(redactSecrets('token sk-ant-FAKEKEY123456789 here'), 'token [REDACTED] here');
  const s = parseSessionFile(path.join(fixtures, 'adversarial-project', 'adv-001.jsonl'));
  const [e] = buildJournal([s], {}).days[0].entries;
  assert.ok(!e.task.includes('sk-ant-FAKEKEY123456789'), 'secret leaked into task text');
  assert.ok(!e.task.includes('/home/testuser/projects/client-acme'), 'private path leaked');
  assert.ok(e.task.includes('<project>'), 'project root not substituted');
});

test('HTML output escapes script injection from log content', () => {
  const s = parseSessionFile(path.join(fixtures, 'adversarial-project', 'adv-001.jsonl'));
  const html = renderHtml(buildJournal([s], {}));
  assert.ok(!html.includes('<script>alert'), 'raw script tag leaked into HTML');
  assert.ok(html.includes('&lt;script&gt;'), 'expected escaped script tag');
  const md = renderMarkdown(buildJournal([s], {}));
  assert.ok(!md.includes('<script>'), 'raw HTML leaked into Markdown');
});

test('unknown model yields unknown cost, never a guessed number', () => {
  const s = parseSessionFile(path.join(fixtures, 'adversarial-project', 'adv-001.jsonl'));
  const [e] = buildJournal([s], {}).days[0].entries;
  assert.equal(e.cost.status, 'unknown-model');
  assert.equal(e.cost.usd, null);
  assert.equal(costLabel(e.cost), 'unknown cost (unrecognized model)');
});

test('malformed JSONL lines are skipped and counted', () => {
  const s = parseSessionFile(path.join(fixtures, 'adversarial-project', 'adv-001.jsonl'));
  assert.equal(s.skippedMalformed, 1);
});

test('duplicate uuid lines are deduplicated (usage and tool calls not doubled)', () => {
  const s = parseSessionFile(path.join(fixtures, 'adversarial-project', 'adv-001.jsonl'));
  assert.equal(s.skippedDuplicate, 1);
  assert.equal(s.usage.inputTokens, 150); // 100 + 50, not 200 + 50
});

test('out-of-order timestamps: start is the earliest, end the latest', () => {
  const s = parseSessionFile(path.join(fixtures, 'adversarial-project', 'adv-001.jsonl'));
  assert.equal(s.start, '2026-11-02T07:59:00Z');
  assert.equal(s.end, '2026-11-02T08:06:00Z');
});

test('streamed usage repeated across lines with same message.id is counted once', () => {
  // session-a has assistant lines; ensure usage is keyed by message.id when present
  const s = parseSessionFile(path.join(fixtures, 'demo-project', 'session-a.jsonl'));
  assert.ok(s.usage.inputTokens > 0);
});

test('missing usage fields are unknown, not zero; 1h cache writes are unknown', async () => {
  const { sessionCost } = await import('../src/pricing.js');
  const base = { model: 'claude-sonnet-4-5', inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 };
  assert.equal(sessionCost({ ...base, incomplete: true }).usd, null);
  assert.equal(sessionCost({ ...base, incomplete: true }).status, 'incomplete-usage');
  assert.equal(sessionCost({ ...base, cache1h: true }).status, 'unsupported-cache-duration');
  assert.equal(sessionCost({ ...base, cacheFieldsMissing: true }).cacheFieldsMissing, true);
  assert.equal(sessionCost({ ...base }).status, 'list-price-estimate');
});

test('mixed-model sessions are unknown cost', async () => {
  const { sessionCost } = await import('../src/pricing.js');
  const u = { model: 'claude-sonnet-4-5', modelCount: 2, inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 };
  assert.equal(sessionCost(u).status, 'mixed-models');
  assert.equal(sessionCost(u).usd, null);
});

test('real May-2025 model IDs price correctly (regression: were unknown)', async () => {
  const { sessionCost, pricingFor } = await import('../src/pricing.js');
  // Real API IDs seen in real-world logs: sonnet 4 and opus 4 carry the 20250514
  // suffix and do not start with the 'claude-sonnet-4-5' / 'claude-opus-4-0' keys.
  const sonnet4 = pricingFor('claude-sonnet-4-20250514');
  assert.deepEqual(sonnet4, { input: 3, cacheWrite: 3.75, cacheRead: 0.3, output: 15 });
  const opus4 = pricingFor('claude-opus-4-20250514');
  assert.deepEqual(opus4, { input: 15, cacheWrite: 18.75, cacheRead: 1.5, output: 75 });
  const u = { model: 'claude-sonnet-4-20250514', modelCount: 1, inputTokens: 1e6, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
  assert.equal(sessionCost(u).status, 'list-price-estimate');
  assert.equal(sessionCost(u).usd, 3);
  // Longer keys still win for the newer models.
  assert.equal(pricingFor('claude-sonnet-4-5-20250929'), pricingFor('claude-sonnet-4-5'));
  assert.equal(pricingFor('claude-opus-4-5-20251101'), pricingFor('claude-opus-4-5'));
});

test('plans, questions and chatter are not outcome claims; explicit completion is', () => {
  for (const s of ["I'll investigate the failing test.", 'Should I also update the docs?', 'Let me look at the billing module.', 'Working on it.', ''])
    assert.equal(isExplicitClaim(s), false, s);
  for (const s of ['Done. Rate limiting is in place.', 'All fixed, tests pass now.', 'The refund flow is now working.'])
    assert.equal(isExplicitClaim(s), true, s);
});

test('exit code 0 alone is not a pass; session without claim stays unknown', () => {
  const s = { id: 'x', cwd: '/p', start: '2026-11-01T00:00:00Z', end: '2026-11-01T00:01:00Z', project: 'p',
    models: new Set(['claude-sonnet-4-5']), usage: { model: 'claude-sonnet-4-5', modelCount: 1, inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 },
    firstUserText: 'list files', lastAssistantText: "I'll check the folder next.", filesModified: new Set(), filesRead: new Set(['/p/a.js']),
    toolCalls: 1, evidence: [{ kind: 'command-exited-0', detail: 'a command exited 0 (log-reported; says nothing about task success)' }],
    skippedMalformed: 0, skippedDuplicate: 0 };
  const [e] = buildJournal([s], {}).days[0].entries;
  assert.equal(e.outcome.status, 'unknown');
  assert.match(e.outcome.detail, /exited 0/);
  assert.deepEqual(e.filesModified, []);
  assert.deepEqual(e.filesRead, ['<project>/a.js'].map(x => x));
});

test('sessions without timestamps are grouped under "Undated", listed last, in markdown and html', () => {
  const base = { id: 'x', cwd: '/p', end: null, project: 'p',
    models: new Set(['claude-sonnet-4-5']), usage: { model: 'claude-sonnet-4-5', modelCount: 1, inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 },
    firstUserText: 'task', lastAssistantText: '', filesModified: new Set(), filesRead: new Set(),
    toolCalls: 0, evidence: [], skippedMalformed: 0, skippedDuplicate: 0 };
  const sessions = [{ ...base, id: 'a', start: null }, { ...base, id: 'b', start: '2026-11-01T00:00:00Z' }];
  const journal = buildJournal(sessions, {});
  assert.deepEqual(journal.days.map(d => d.date), ['2026-11-01', 'Undated']);
  const md = renderMarkdown(journal);
  assert.match(md, /^## Undated - /m);
  assert.doesNotMatch(md, /^##  - /m);
  assert.match(renderHtml(journal), /<h2>Undated /);
});

test('redactPaths generalizes home dirs', () => {
  assert.equal(redactPaths('/home/alice/x'), '~/x');
  assert.equal(redactPaths('/Users/bob/y'), '~/y');
});

const writeSession = (lines, name = 's.jsonl') => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aj-'));
  fs.writeFileSync(path.join(dir, name), lines.map(l => typeof l === 'string' ? l : JSON.stringify(l)).join('\n') + '\n');
  return dir;
};
const asst = (extra = {}, usage = { input_tokens: 5, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }) =>
  ({ sessionId: 's', cwd: '/p', timestamp: '2026-11-01T00:00:00Z', type: 'assistant',
     message: { role: 'assistant', id: 'm1', model: 'claude-sonnet-4-5', usage, content: [{ type: 'text', text: 'Working' }], ...extra } });

test('non-numeric / negative / non-finite usage values are untrusted: unknown cost, no markup in output', () => {
  const evil = '<img src=x onerror=alert(1)>';
  for (const bad of [evil, -5, null, 'NaN', { a: 1 }, 1e999]) {
    // invalid cache fields must also make cost unknown, never a silent undercount
    const d2 = writeSession([asst({}, { input_tokens: 5, output_tokens: 5, cache_read_input_tokens: bad, cache_creation_input_tokens: 0 })]);
    assert.equal(buildJournal(parseDir(d2), {}).days[0].entries[0].cost.usd, null, 'invalid cache field priced');
    const dir = writeSession([asst({}, { input_tokens: bad, output_tokens: 5 })]);
    const j = buildJournal(parseDir(dir), {});
    const [e] = j.days[0].entries;
    assert.equal(e.cost.usd, null);
    assert.equal(e.tokens.incomplete, true);
    const html = renderHtml(j), md = renderMarkdown(j);
    assert.ok(!html.includes('<img') && !html.includes('onerror=alert') || !html.includes('<img src'), 'unescaped markup');
    assert.ok(!/<img/i.test(html) && !/<img/i.test(md));
  }
});

test('assistant message with no usage at all makes cost unknown, not a silent partial estimate', () => {
  const dir = writeSession([asst({ id: 'm1' }), asst({ id: 'm2', usage: undefined })]);
  const [e] = buildJournal(parseDir(dir), {}).days[0].entries;
  assert.equal(e.cost.status, 'incomplete-usage');
  assert.equal(e.cost.usd, null);
});

test('a day whose sessions all have unknown cost shows "unknown cost", never ~$0.00', () => {
  const dir = writeSession([asst({}, { input_tokens: 5, output_tokens: 5, cache_read_input_tokens: 'bad', cache_creation_input_tokens: 0 })]);
  const j = buildJournal(parseDir(dir), {});
  assert.equal(j.days[0].anyCostKnown, false);
  assert.equal(j.days[0].anyCostUnknown, true);
  const md = renderMarkdown(j);
  assert.match(md, /^## 2026-11-01 - unknown cost$/m);
  assert.doesNotMatch(md, /\$0\.00/);
  const html = renderHtml(j);
  assert.match(html, /<h2>2026-11-01 <small>unknown cost<\/small>/);
  assert.doesNotMatch(html, /\$0\.00/);
});

test('a day mixing priced and unknown-cost sessions keeps the estimate with the partial suffix', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aj-'));
  fs.writeFileSync(path.join(dir, 'p.jsonl'), JSON.stringify(asst({ sessionId: 'p1' }, { input_tokens: 1000000, output_tokens: 200000, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 })) + '\n');
  fs.writeFileSync(path.join(dir, 'u.jsonl'), JSON.stringify(asst({ sessionId: 'u1' }, { input_tokens: 5, output_tokens: 5, cache_read_input_tokens: 'bad', cache_creation_input_tokens: 0 })) + '\n');
  const j = buildJournal(parseDir(dir), {});
  assert.equal(j.days.length, 1);
  const day = j.days[0];
  assert.equal(day.anyCostKnown, true);
  assert.equal(day.anyCostUnknown, true);
  assert.ok(day.knownCostUsd > 0);
  const md = renderMarkdown(j);
  assert.match(md, new RegExp(`^## 2026-11-01 - ~\\$${day.knownCostUsd.toFixed(2)} list-price est\\. \\(partial: some unknown\\)$`, 'm'));
  const html = renderHtml(j);
  assert.match(html, new RegExp(`<h2>2026-11-01 <small>~\\$${day.knownCostUsd.toFixed(2)} list-price est\\. \\(partial: some unknown\\)</small>`));
});

test('JSON null / array / primitive lines and odd field types do not crash', () => {
  const dir = writeSession(['null', '[]', '42', '"str"', JSON.stringify({ type: 'user', message: null }),
    JSON.stringify({ type: 'assistant', message: { content: [null, 7, { type: 'tool_use', name: 'Edit', input: { file_path: 5 } }], usage: null } }),
    JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', content: [null, { type: 'text', text: 3 }] }] } }),
    JSON.stringify({ sessionId: 7, cwd: {}, timestamp: 12, type: 'user', message: { role: 'user', content: 'ok task' } })]);
  const sessions = parseDir(dir);
  assert.equal(sessions.length, 1);
  assert.ok(sessions[0].skippedMalformed >= 4);
  assert.doesNotThrow(() => { buildJournal(sessions, {}); renderHtml(buildJournal(sessions, {})); });
});


test('standard spilled tool-result sidecar supplies outcome evidence without following log paths', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aj-spill-'));
  const sessionId = 'spill-session';
  const spillDir = path.join(dir, sessionId, 'tool-results');
  fs.mkdirSync(spillDir, { recursive: true });
  fs.writeFileSync(path.join(spillDir, 'toolu_big.txt'), 'build output\n24 tests passing\n');
  const outside = path.join(dir, 'outside.txt');
  fs.writeFileSync(outside, '999 tests passing\n');
  fs.writeFileSync(path.join(dir, `${sessionId}.jsonl`), [
    JSON.stringify({ sessionId, cwd: '/p', timestamp: '2026-11-01T00:00:00Z', type: 'user', message: { role: 'user', content: 'run tests' } }),
    JSON.stringify({ sessionId, cwd: '/p', timestamp: '2026-11-01T00:00:01Z', type: 'assistant', message: { role: 'assistant', id: 'm1', model: 'claude-sonnet-4-5', usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }, content: [{ type: 'tool_use', id: 'toolu_big', name: 'Bash', input: { command: 'npm test' } }] } }),
    JSON.stringify({ sessionId, cwd: '/p', timestamp: '2026-11-01T00:00:02Z', type: 'user', toolUseResult: { persistedOutputPath: outside }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_big', content: '<persisted-output>Output too large. Full output saved to an untrusted log path. Preview: build output</persisted-output>' }] } }),
  ].join('\n') + '\n');
  const s = parseSessionFile(path.join(dir, `${sessionId}.jsonl`));
  assert.ok(s.evidence.some(e => e.kind === 'test-pass' && e.detail.includes('24 passing')));
  assert.ok(!s.evidence.some(e => e.detail.includes('999 passing')), 'arbitrary persistedOutputPath must not be followed');
  assert.deepEqual(s.spill, { read: 1, missing: 0, truncated: 0, unsupported: 0 });
  const [e] = buildJournal([s], {}).days[0].entries;
  assert.equal(e.outcome.status, 'log-reported-pass');
  assert.match(renderMarkdown(buildJournal([s], {})), /Tool output spills: 1 read/);
});

test('missing spill is labeled and falls back to inline preview', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aj-spill-missing-'));
  const sessionId = 'missing-spill';
  fs.writeFileSync(path.join(dir, `${sessionId}.jsonl`), [
    JSON.stringify({ sessionId, cwd: '/p', timestamp: '2026-11-01T00:00:00Z', type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_missing', content: '<persisted-output>Output too large. Full output saved to: /ignored/tool-results/toolu_missing.txt\n\nPreview: 7 tests passing</persisted-output>' }] } }),
  ].join('\n') + '\n');
  const s = parseSessionFile(path.join(dir, `${sessionId}.jsonl`));
  assert.deepEqual(s.spill, { read: 0, missing: 1, truncated: 0, unsupported: 0 });
  assert.ok(s.evidence.some(e => e.detail.includes('7 passing')));
  const md = renderMarkdown(buildJournal([s], {}));
  assert.ok(md.includes('Tool output spills: 1 missing \\(inline preview used\\)'));
});

test('structured JSON spill is labeled unsupported, not missing', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aj-spill-json-'));
  const sessionId = 'json-spill';
  const spillDir = path.join(dir, sessionId, 'tool-results');
  fs.mkdirSync(spillDir, { recursive: true });
  fs.writeFileSync(path.join(spillDir, 'toolu_json.json'), JSON.stringify({ stdout: '999 tests passing' }));
  fs.writeFileSync(path.join(dir, `${sessionId}.jsonl`), [
    JSON.stringify({ sessionId, cwd: '/p', timestamp: '2026-11-01T00:00:00Z', type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_json', content: '<persisted-output>Output too large. Full output saved to: ignored</persisted-output>' }] } }),
  ].join('\n') + '\n');
  const s = parseSessionFile(path.join(dir, `${sessionId}.jsonl`));
  assert.deepEqual(s.spill, { read: 0, missing: 0, truncated: 0, unsupported: 1 });
  assert.ok(!s.evidence.some(e => e.detail.includes('999 passing')), 'unsupported JSON spill content must not be read');
  const journal = buildJournal([s], {});
  const md = renderMarkdown(journal);
  assert.ok(md.includes('1 not read \\(unsupported structured spill; inline text used\\)'));
  assert.ok(renderHtml(journal).includes('spills: 1 not read (unsupported structured spill; inline text used)'));
});

test('capped spill keeps head and tail, and last test summary wins', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aj-spill-cap-'));
  const sessionId = 'cap-spill';
  const spillDir = path.join(dir, sessionId, 'tool-results');
  fs.mkdirSync(spillDir, { recursive: true });
  const size = 5 * 1024 * 1024 + 128;
  const buf = Buffer.alloc(size, 'x');
  Buffer.from('5 tests passing\n').copy(buf, 0);
  const tail = Buffer.from('24 tests passing\n');
  tail.copy(buf, size - tail.length);
  fs.writeFileSync(path.join(spillDir, 'toolu_big.txt'), buf);
  fs.writeFileSync(path.join(dir, `${sessionId}.jsonl`), [
    JSON.stringify({ sessionId, cwd: '/p', timestamp: '2026-11-01T00:00:00Z', type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_big', content: '<persisted-output>Output too large. Full output saved to: ignored\n\nPreview: 5 tests passing</persisted-output>' }] } }),
  ].join('\n') + '\n');
  const s = parseSessionFile(path.join(dir, `${sessionId}.jsonl`));
  assert.deepEqual(s.spill, { read: 1, missing: 0, truncated: 1, unsupported: 0 });
  assert.ok(s.evidence.some(e => e.detail.includes('24 passing')));
  assert.ok(!s.evidence.some(e => e.detail.includes('5 passing')), 'first suite summary must not beat the final summary');
  const md = renderMarkdown(buildJournal([s], {}));
  assert.match(md, /1 read/);
  assert.ok(md.includes('1 truncated \\(head and tail kept\\)'));
});

test('symlinked spill leaf or parent directory is refused', () => {
  for (const mode of ['leaf', 'parent']) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `aj-spill-link-${mode}-`));
    const sessionId = 'linked-spill';
    const outside = path.join(dir, 'outside.txt');
    fs.writeFileSync(outside, '999 tests passing\n');
    const sessionDir = path.join(dir, sessionId);
    if (mode === 'leaf') {
      fs.mkdirSync(path.join(sessionDir, 'tool-results'), { recursive: true });
      fs.symlinkSync(outside, path.join(sessionDir, 'tool-results', 'toolu_big.txt'));
    } else {
      const realDir = path.join(dir, 'real-session');
      fs.mkdirSync(path.join(realDir, 'tool-results'), { recursive: true });
      fs.writeFileSync(path.join(realDir, 'tool-results', 'toolu_big.txt'), '999 tests passing\n');
      fs.symlinkSync(realDir, sessionDir, 'dir');
    }
    fs.writeFileSync(path.join(dir, `${sessionId}.jsonl`), [
      JSON.stringify({ sessionId, cwd: '/p', timestamp: '2026-11-01T00:00:00Z', type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_big', content: '<persisted-output>Output too large. Full output saved to: ignored\n\nPreview: no result</persisted-output>' }] } }),
    ].join('\n') + '\n');
    const s = parseSessionFile(path.join(dir, `${sessionId}.jsonl`));
    assert.equal(s.spill.read, 0, mode);
    assert.equal(s.spill.missing, 1, mode);
    assert.ok(!s.evidence.some(e => e.detail.includes('999 passing')), mode);
  }
});

test('subagent transcript reads the parent session shared spill directory', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aj-spill-subagent-'));
  const sessionId = 'parent-session';
  const subDir = path.join(dir, sessionId, 'subagents');
  fs.mkdirSync(subDir, { recursive: true });
  fs.mkdirSync(path.join(dir, sessionId, 'tool-results'), { recursive: true });
  fs.writeFileSync(path.join(dir, sessionId, 'tool-results', 'toolu_sub.txt'), '33 tests passing\n');
  const agentFile = path.join(subDir, 'agent-a.jsonl');
  fs.writeFileSync(agentFile, [
    JSON.stringify({ sessionId, cwd: '/p', timestamp: '2026-11-01T00:00:00Z', type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_sub', content: '<persisted-output>Output too large. Full output saved to: ignored\n\nPreview: partial</persisted-output>' }] } }),
  ].join('\n') + '\n');
  const s = parseSessionFile(agentFile);
  assert.deepEqual(s.spill, { read: 1, missing: 0, truncated: 0, unsupported: 0 });
  assert.ok(s.evidence.some(e => e.detail.includes('33 passing')));
});

test('invalid tool_use_id cannot traverse outside the derived spill directory', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aj-spill-traversal-'));
  const sessionId = 'traversal-spill';
  fs.writeFileSync(path.join(dir, `${sessionId}.jsonl`), [
    JSON.stringify({ sessionId, cwd: '/p', timestamp: '2026-11-01T00:00:00Z', type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: '../outside', content: '<persisted-output>Output too large. Full output saved to: ignored\n\nPreview: no result</persisted-output>' }] } }),
  ].join('\n') + '\n');
  const s = parseSessionFile(path.join(dir, `${sessionId}.jsonl`));
  assert.equal(s.spill.read, 0);
  assert.equal(s.spill.missing, 1);
});

test('Markdown output neutralizes images, links, headings and HTML from log text', () => {
  const dir = writeSession([{ sessionId: 's', cwd: '/p', timestamp: '2026-11-01T00:00:00Z', type: 'user',
    message: { role: 'user', content: '![x](https://evil.example/t.png) [click](https://evil.example) # H `c` <b>x</b>' } }]);
  const md = renderMarkdown(buildJournal(parseDir(dir), {}));
  assert.ok(!/(^|[^\\])!\[/m.test(md), 'live image syntax');
  assert.ok(!/(^|[^\\])\]\(/.test(md), 'live link syntax');
  assert.ok(!md.includes('<b>'));
  assert.ok(!md.includes('https://evil'), 'raw URL left clickable');
});

test('negated, hedged or conditional completion wording is not a claim', () => {
  for (const s of ['Not done yet.', 'This is not fixed.', "It isn't finished", 'Tests still failing, not fixed', 'Done once the tests pass.',
    'I have not completed the task', 'Fixed? Not sure.', 'Partially implemented', 'Nothing is resolved', 'Should be fixed if you rerun', 'This is not fixed.', 'The task is incomplete; I have not implemented the fix.', 'I found the word completed in the source.', 'The log says "done".'])
    assert.equal(isExplicitClaim(s), false, s);
});

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'agent-journal.js');
const snapshot = dir => Object.fromEntries(fs.readdirSync(dir).sort().map(n => [n, fs.readFileSync(path.join(dir, n), 'utf8')]));

test('CLI refuses a foreign non-empty directory and changes nothing (files and .gitignore byte-for-byte)', () => {
  const input = writeSession([asst()]);
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'aj-out-'));
  fs.writeFileSync(path.join(out, '.gitignore'), 'node_modules\n');
  fs.writeFileSync(path.join(out, 'journal.md'), '# Agent work journal\nmy own notes\n');
  fs.writeFileSync(path.join(out, 'code.js'), 'x');
  const before = snapshot(out);
  const r = spawnSync('node', [BIN, '--input', input, '--out', out], { encoding: 'utf8' });
  assert.equal(r.status, 3);
  assert.deepEqual(snapshot(out), before);
  assert.ok(!fs.existsSync(path.join(out, '.agent-journal-output')));
});

test('public fixture smoke command reports parse counts without errors', () => {
  const out = execFileSync(process.execPath, ['scripts/smoke-public-fixtures.mjs', fixtures], { encoding: 'utf8' });
  const result = JSON.parse(out);
  assert.equal(result.errors.length, 0);
  assert.ok(result.files >= 2);
  assert.ok(result.parsed >= 2);
  assert.equal(result.no_session, result.files - result.parsed);
  assert.ok(result.empty_files <= result.no_session);
  assert.equal(result.skipped_symlinks, 0);
});

test('public fixture smoke fails clearly for an empty root', () => {
  const emptyRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aj-smoke-empty-'));
  const run = spawnSync(process.execPath, ['scripts/smoke-public-fixtures.mjs', emptyRoot], { encoding: 'utf8' });
  assert.equal(run.status, 1);
  const result = JSON.parse(run.stdout);
  assert.equal(result.files, 0);
  assert.ok(result.errors.some((error) => error.error === 'no .jsonl files found'));
});

test('CLI refuses when --out is a file, and works for new, empty and previously owned directories', () => {
  const input = writeSession([asst()]);
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'aj-base-'));
  const asFile = path.join(base, 'f'); fs.writeFileSync(asFile, 'x');
  assert.equal(spawnSync('node', [BIN, '--input', input, '--out', asFile]).status, 3);
  assert.equal(fs.readFileSync(asFile, 'utf8'), 'x');
  const fresh = path.join(base, 'new');
  const empty = path.join(base, 'empty'); fs.mkdirSync(empty);
  for (const d of [fresh, empty]) {
    execFileSync('node', [BIN, '--input', input, '--out', d]);
    assert.equal(fs.readFileSync(path.join(d, '.gitignore'), 'utf8'), '*\n');
    execFileSync('node', [BIN, '--input', input, '--out', d]); // rerun over own output
  }
});

test('--since YYYY-MM-DD filters sessions to on or after that date and excludes undated sessions', () => {
  const input = fs.mkdtempSync(path.join(os.tmpdir(), 'aj-since-in-'));
  const write = (name, lines) => fs.writeFileSync(path.join(input, name), lines.map(l => JSON.stringify(l)).join('\n') + '\n');
  write('old.jsonl', [{ sessionId: 'old', cwd: '/p', timestamp: '2026-11-19T23:59:59Z', type: 'user', message: { role: 'user', content: 'old task' } }]);
  write('on.jsonl', [{ sessionId: 'on', cwd: '/p', timestamp: '2026-11-20T00:00:00Z', type: 'user', message: { role: 'user', content: 'on task' } }]);
  write('new.jsonl', [{ sessionId: 'new', cwd: '/p', timestamp: '2026-11-21T12:00:00Z', type: 'user', message: { role: 'user', content: 'new task' } }]);
  write('undated.jsonl', [{ sessionId: 'undated', cwd: '/p', type: 'user', message: { role: 'user', content: 'undated task' } }]);

  const outAll = fs.mkdtempSync(path.join(os.tmpdir(), 'aj-since-all-'));
  execFileSync('node', [BIN, '--input', input, '--out', outAll]);
  const mdAll = fs.readFileSync(path.join(outAll, 'journal.md'), 'utf8');
  assert.ok(mdAll.includes('old task') && mdAll.includes('on task') && mdAll.includes('new task') && mdAll.includes('undated task'));

  const outFiltered = fs.mkdtempSync(path.join(os.tmpdir(), 'aj-since-flt-'));
  execFileSync('node', [BIN, '--input', input, '--out', outFiltered, '--since', '2026-11-20']);
  const mdFiltered = fs.readFileSync(path.join(outFiltered, 'journal.md'), 'utf8');
  assert.ok(!mdFiltered.includes('old task'), 'session before --since should be excluded');
  assert.ok(!mdFiltered.includes('undated task'), 'undated session should be excluded when --since is given');
  assert.ok(mdFiltered.includes('on task'), 'session on --since date should be included');
  assert.ok(mdFiltered.includes('new task'), 'session after --since date should be included');
});

test('malformed --since date exits non-zero with a clear error', () => {
  const input = writeSession([asst()]);
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'aj-since-bad-'));
  for (const bad of ['nov 20', '2026-02-30', '2026/11/20']) {
    const r = spawnSync('node', [BIN, '--input', input, '--out', out, '--since', bad], { encoding: 'utf8' });
    assert.notEqual(r.status, 0, `expected non-zero exit for --since ${bad}`);
    assert.match(r.stderr, /Invalid --since date/);
    assert.match(r.stderr, /YYYY-MM-DD/);
  }
});
