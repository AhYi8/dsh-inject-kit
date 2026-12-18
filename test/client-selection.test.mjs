// 客户端选择器回归测试：slot 下发的 session- 前缀 sessionId 必须能命中
// Host 持久化的裸 UUID 键快照（AGENTS 选择与身份覆盖共用同一归一化规则）。
// 运行：node --test test/*.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import React from 'react';

function loadClientInternal() {
  const source = fs.readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
  let definition = null;
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(def) { definition = def; },
      },
    },
  };
  vm.runInNewContext(source, sandbox, { filename: 'lib/client.js' });
  assert.ok(definition && typeof definition.factory === 'function', 'client bundle 应注册到 ModuleLoader');
  // 工厂顶层只保存 React.createElement 引用，不会调用 hooks 或访问 DOM。
  // 构建入口还会静态引用 ReactDOM 与 DSH 共享模块；此处只验证工厂导出，
  // 不渲染组件，因此以空模块满足静态 require 即可。
  const exported = definition.factory((name) => {
    if (name === 'react') return React;
    if (name === 'react/jsx-runtime' || name === 'react-dom' || name === 'react-dom/client' || name.startsWith('@deepseek-ai/')) return {};
    throw new Error(`unexpected require: ${name}`);
  });
  return exported.__internal;
}

const { canonicalSid, selectedPresetId } = loadClientInternal();
const RAW_SID = 'session-d8ddcfb2-db3d-4b26-bf14-37ccfa228570';
const BARE_SID = 'd8ddcfb2-db3d-4b26-bf14-37ccfa228570';
const GLM_ID = 'a4692de5-b001-48c1-908d-fd89a9d2b63d';

test('canonicalSid：去 session- 前缀且对裸 uuid 幂等', () => {
  assert.equal(canonicalSid(RAW_SID), BARE_SID);
  assert.equal(canonicalSid(BARE_SID), BARE_SID);
  assert.equal(canonicalSid(undefined), undefined);
  assert.equal(canonicalSid(null), null);
});

test('selectedPresetId：带前缀的 slot sessionId 命中裸 UUID 键的 AGENTS 选择（回归）', () => {
  const selections = { [BARE_SID]: { presetId: GLM_ID, name: 'GLM-5.3-Flash 破限' } };
  assert.equal(selectedPresetId(RAW_SID, selections), GLM_ID);
});

test('selectedPresetId：裸 uuid 同样命中，兼容不同调用方传入形态', () => {
  const selections = { [BARE_SID]: { presetId: GLM_ID } };
  assert.equal(selectedPresetId(BARE_SID, selections), GLM_ID);
});

test('selectedPresetId：身份覆盖表（mode=remove 且 presetId 非空）回显同一预设', () => {
  const overrides = {
    [BARE_SID]: {
      mode: 'remove',
      text: '',
      name: '空身份',
      presetId: '7d0d3613-babb-44b4-bd05-3c47310f1f4e',
    },
  };
  assert.equal(selectedPresetId(RAW_SID, overrides), '7d0d3613-babb-44b4-bd05-3c47310f1f4e');
});

test('selectedPresetId：未选择、未知会话、缺失或损坏数据统一回退空串（默认/原生）', () => {
  const entries = { [BARE_SID]: { presetId: GLM_ID } };
  const cases = [
    [RAW_SID, {}],
    [RAW_SID, null],
    [RAW_SID, undefined],
    [RAW_SID, 'bad'],
    [undefined, entries],
    ['', entries],
    ['session-unknown', entries],
    [RAW_SID, { [BARE_SID]: null }],
    [RAW_SID, { [BARE_SID]: {} }],
    [RAW_SID, { [BARE_SID]: { presetId: 123 } }],
    [RAW_SID, { [RAW_SID]: { presetId: GLM_ID } }],
  ];
  for (const [sid, map] of cases) {
    assert.equal(selectedPresetId(sid, map), '');
  }
});
