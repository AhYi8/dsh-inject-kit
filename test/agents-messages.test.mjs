// AGENTS 预设消息归一化单测：覆盖压缩重建基线、原生增量下发、钩子顺序防御与普通注入。
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  PRESET_SOURCE_SCOPE,
  textOf,
  isAgentInstructionsSource,
  isPresetInstructionsMessage,
  normalizePresetInstructions,
} from '../lib/agents-messages.js';

const DESIRED = '<system-reminder>\nPRESET AGENTS BODY\n</system-reminder>';
const PRESET_NAME = 'GLM-5.3-Flash 破限';

const user = () => ({
  id: 'u1',
  role: 'user',
  content: [{ type: 'text', text: '重放一下这个激活！' }],
  source: { kind: 'user', rpcId: 'r1' },
});

const runtime = () => ({
  id: 'rt1',
  role: 'user',
  content: [{ type: 'text', text: '<system-reminder>runtime</system-reminder>' }],
  source: { kind: 'runtime-context', form: 'snapshot', sections: [] },
});

const nativeMessage = (overrides = {}) => ({
  id: 'n1',
  role: 'user',
  content: [{ type: 'text', text: '<system-reminder>\nDEFAULT ~/.dsh/AGENTS.md\n</system-reminder>' }],
  source: {
    kind: 'agent-instructions',
    form: 'instructions',
    baseline: true,
    baselineIdentity: '{"projectRoot":""}',
    changes: [{ action: 'set', scope: 'user-global\u0000AGENTS.md', path: '~/.dsh/AGENTS.md', digest: 'abc' }],
  },
  ...overrides,
});

const presetMessage = (overrides = {}) => ({
  id: 'p-old',
  role: 'user',
  content: [{ type: 'text', text: '<system-reminder>\nOLD PRESET\n</system-reminder>' }],
  source: {
    kind: 'agent-instructions',
    form: 'instructions',
    changes: [{ action: 'set', scope: PRESET_SOURCE_SCOPE, path: 'preset:旧预设' }],
  },
  ...overrides,
});

function normalize(messages, options = {}) {
  let seq = 0;
  const input = {
    desired: DESIRED,
    history: options.history,
    presetName: PRESET_NAME,
    createId: () => `new-${++seq}`,
    ...options,
  };
  return normalizePresetInstructions(messages, input);
}

test('谓词：识别原生与插件自有的 agent-instructions，普通消息不受影响', () => {
  assert.equal(isAgentInstructionsSource(nativeMessage()), true);
  assert.equal(isAgentInstructionsSource(user()), false);
  assert.equal(isPresetInstructionsMessage(nativeMessage()), false);
  assert.equal(isPresetInstructionsMessage(presetMessage()), true);
  // changes 损坏的旧数据按原生（非自有）处理，不抛错
  assert.equal(isPresetInstructionsMessage({ source: { kind: 'agent-instructions' } }), false);
  assert.equal(isPresetInstructionsMessage(null), false);
  // 原生协调可能回声 dsh-inject-kit 的 remove；仅 set + preset: 路径才是插件自有消息
  assert.equal(isPresetInstructionsMessage({
    source: {
      kind: 'agent-instructions',
      changes: [{ action: 'remove', scope: PRESET_SOURCE_SCOPE, path: `preset:${PRESET_NAME}` }],
    },
  }), false);
  assert.equal(isPresetInstructionsMessage({
    source: {
      kind: 'agent-instructions',
      changes: [{ action: 'set', scope: PRESET_SOURCE_SCOPE, path: 'other:path' }],
    },
  }), false);
  assert.equal(textOf({ content: [{ type: 'text', text: 'a' }, { type: 'image' }, { type: 'text', text: 'b' }] }), 'a\nb');
  assert.equal(textOf({ content: 'plain' }), 'plain');
  assert.equal(textOf(null), '');
});

test('压缩后重建原生基线：移除原生默认块，在原位置替换为唯一插件预设块（回归）', () => {
  const claimed = user();
  const messages = [claimed, nativeMessage(), runtime()];
  const result = normalize(messages, { history: [claimed] });

  assert.equal(result.action, 'replaced-native');
  assert.equal(result.removedNative, 1);
  assert.equal(result.messages.length, 3);
  assert.deepEqual(result.messages.map((m) => m.id), ['u1', 'new-1', 'rt1']);

  const injected = result.messages[1];
  assert.equal(textOf(injected), DESIRED);
  assert.equal(injected.role, 'user');
  assert.deepEqual(injected.source, {
    kind: 'agent-instructions',
    form: 'instructions',
    changes: [{ action: 'set', scope: PRESET_SOURCE_SCOPE, path: `preset:${PRESET_NAME}` }],
  });
  // 原生消息不得被就地修改；替换消息不携带 baseline 标记，否则清空选区后原生不再补发默认块
  assert.ok(textOf(messages[1]).includes('DEFAULT ~/.dsh/AGENTS.md'));
  assert.equal(injected.source.baseline, undefined);
  assert.equal(injected.source.baselineIdentity, undefined);
  assert.equal(result.messages.filter(isAgentInstructionsSource).length, 1);
  assert.equal(result.messages.filter(isPresetInstructionsMessage).length, 1);
});

test('原生 AGENTS.md 增量更新（无 baseline 标记）：同样被抑制且不落入本批次', () => {
  const claimed = user();
  const delta = nativeMessage({
    id: 'n2',
    source: {
      kind: 'agent-instructions',
      form: 'instructions',
      changes: [{ action: 'replace', scope: 'user-global\u0000AGENTS.md', path: '~/.dsh/AGENTS.md', digest: 'def' }],
    },
  });
  const result = normalize([claimed, delta, runtime()], { history: [claimed] });

  assert.equal(result.action, 'replaced-native');
  assert.equal(result.removedNative, 1);
  assert.equal(result.messages.some((m) => m.id === 'n2'), false);
  assert.equal(textOf(result.messages[1]), DESIRED);
  assert.deepEqual(result.messages.map((m) => m.id), ['u1', 'new-1', 'rt1']);
});

test('普通步骤无原生指令：沿用既有行为，在最后一条本步认领消息之后注入一次', () => {
  const claimed = user();
  const messages = [claimed, runtime()];
  const result = normalize(messages, { history: [claimed] });

  assert.equal(result.action, 'injected');
  assert.equal(result.removedNative, 0);
  assert.deepEqual(result.messages.map((m) => m.id), ['u1', 'new-1', 'rt1']);
  assert.equal(textOf(result.messages[1]), DESIRED);
  assert.equal(isPresetInstructionsMessage(result.messages[1]), true);
  // 原数组与消息对象不变
  assert.deepEqual(messages.map((m) => m.id), ['u1', 'rt1']);
});

test('可见上下文已有同一预设且本批次无指令：跳过重复注入，原样返回（避免每步重复 26K 级正文）', () => {
  const claimed = user();
  const visibleTail = presetMessage({
    id: 'p-visible',
    content: [{ type: 'text', text: DESIRED }],
    source: {
      kind: 'agent-instructions',
      form: 'instructions',
      changes: [{ action: 'set', scope: PRESET_SOURCE_SCOPE, path: `preset:${PRESET_NAME}` }],
    },
  });
  const messages = [claimed, runtime()];
  const result = normalize(messages, { history: [claimed], visibleInstructionTail: visibleTail });

  assert.equal(result.action, 'none');
  assert.equal(result.messages, messages);
  assert.equal(result.removedNative, 0);
  assert.equal(result.messages.filter(isPresetInstructionsMessage).length, 0);
});

test('可见上下文已有同一预设且原生重新下发：只清除原生块，不再重复写入预设', () => {
  const claimed = user();
  const visibleTail = presetMessage({
    id: 'p-visible',
    content: [{ type: 'text', text: DESIRED }],
    source: {
      kind: 'agent-instructions',
      form: 'instructions',
      changes: [{ action: 'set', scope: PRESET_SOURCE_SCOPE, path: `preset:${PRESET_NAME}` }],
    },
  });
  const messages = [claimed, nativeMessage(), runtime()];
  const result = normalize(messages, { history: [claimed], visibleInstructionTail: visibleTail });

  assert.equal(result.action, 'suppressed-native');
  assert.equal(result.removedNative, 1);
  assert.deepEqual(result.messages.map((m) => m.id), ['u1', 'rt1']);
  assert.equal(result.messages.some(isAgentInstructionsSource), false);
  assert.equal(textOf(messages[1]).includes('DEFAULT ~/.dsh/AGENTS.md'), true);
});

test('可见最后一条指令不是当前预设（其他预设／原生默认）或已确认无指令：仍注入当前预设', () => {
  const claimed = user();
  const visibleCases = [
    presetMessage({ content: [{ type: 'text', text: '<system-reminder>OTHER PRESET</system-reminder>' }] }),
    nativeMessage(),
    null,
    undefined,
  ];
  for (const visibleInstructionTail of visibleCases) {
    const messages = [claimed, runtime()];
    const result = normalize(messages, { history: [claimed], visibleInstructionTail });
    assert.equal(result.action, 'injected');
    assert.deepEqual(result.messages.map((m) => m.id), ['u1', 'new-1', 'rt1']);
    assert.equal(textOf(result.messages[1]), DESIRED);
  }
});

test('原生回声的 remove 消息不被误判为插件自有：按原生抑制并替换为当前预设', () => {
  const claimed = user();
  const echoRemove = nativeMessage({
    id: 'n-remove',
    source: {
      kind: 'agent-instructions',
      form: 'instructions',
      changes: [{ action: 'remove', scope: PRESET_SOURCE_SCOPE, path: `preset:${PRESET_NAME}` }],
    },
  });
  const result = normalize([claimed, echoRemove, runtime()], { history: [claimed] });

  assert.equal(result.action, 'replaced-native');
  assert.equal(result.removedNative, 1);
  assert.deepEqual(result.messages.map((m) => m.id), ['u1', 'new-1', 'rt1']);
  assert.equal(isPresetInstructionsMessage(result.messages[1]), true);
});

test('防御路径：内层已注入预设、外层又补入原生块时，只保留一条预设并移除原生', () => {
  const claimed = user();
  const innerPreset = presetMessage({
    id: 'p-inner',
    content: [{ type: 'text', text: DESIRED }],
    source: {
      kind: 'agent-instructions',
      form: 'instructions',
      changes: [{ action: 'set', scope: PRESET_SOURCE_SCOPE, path: `preset:${PRESET_NAME}` }],
    },
  });
  const messages = [claimed, nativeMessage(), innerPreset, runtime()];
  const result = normalize(messages, { history: [claimed] });

  assert.equal(result.action, 'replaced-native');
  assert.equal(result.removedNative, 1);
  assert.deepEqual(result.messages.map((m) => m.id), ['u1', 'p-inner', 'rt1']);
  assert.equal(textOf(result.messages[1]), DESIRED);
  assert.equal(result.messages.filter(isAgentInstructionsSource).length, 1);
});

test('多条原生指令同批出现：在第一条位置替换为一条预设，其余全部移除', () => {
  const claimed = user();
  const first = nativeMessage({ id: 'n1' });
  const second = nativeMessage({ id: 'n2' });
  const result = normalize([claimed, first, second, runtime()], { history: [claimed] });

  assert.equal(result.action, 'replaced-native');
  assert.equal(result.removedNative, 2);
  assert.deepEqual(result.messages.map((m) => m.id), ['u1', 'new-1', 'rt1']);
  assert.equal(textOf(result.messages[1]), DESIRED);
});

test('已有预设块且无原生块：内容一致时原样返回同一引用', () => {
  const claimed = user();
  const current = presetMessage({
    content: [{ type: 'text', text: DESIRED }],
    source: {
      kind: 'agent-instructions',
      form: 'instructions',
      changes: [{ action: 'set', scope: PRESET_SOURCE_SCOPE, path: `preset:${PRESET_NAME}` }],
    },
  });
  const messages = [claimed, current, runtime()];
  const result = normalize(messages, { history: [claimed] });

  assert.equal(result.action, 'none');
  assert.equal(result.messages, messages);
  assert.equal(result.removedNative, 0);
});

test('已有预设块但内容或路径过期：原位更新且保留原 id，不重复注入', () => {
  const claimed = user();
  const stale = presetMessage({ id: 'p-stale' });
  const duplicate = presetMessage({ id: 'p-dup', content: [{ type: 'text', text: DESIRED }] });
  const messages = [claimed, stale, duplicate, runtime()];
  const result = normalize(messages, { history: [claimed] });

  assert.equal(result.action, 'updated');
  assert.equal(result.removedNative, 0);
  assert.deepEqual(result.messages.map((m) => m.id), ['u1', 'p-stale', 'rt1']);
  assert.equal(textOf(result.messages[1]), DESIRED);
  assert.deepEqual(result.messages[1].source.changes, [
    { action: 'set', scope: PRESET_SOURCE_SCOPE, path: `preset:${PRESET_NAME}` },
  ]);
});

test('空消息列表也不抛错：生成最小可用预设消息', () => {
  const result = normalize([], { history: [] });
  assert.equal(result.action, 'injected');
  assert.equal(result.messages.length, 1);
  assert.equal(result.messages[0].role, 'user');
  assert.equal(textOf(result.messages[0]), DESIRED);
});
