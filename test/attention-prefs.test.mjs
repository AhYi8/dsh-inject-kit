// 「需要关注」UI 偏好：默认值、持久化、损坏值与无存储降级。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createAttentionPreferences, ATTENTION_ENABLED_KEY, ATTENTION_COLLAPSED_KEY } from '../src/client/attention/prefs.js';

function memoryStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (key) => data.has(key) ? data.get(key) : null,
    setItem: (key, value) => data.set(key, String(value)),
    dump: () => Object.fromEntries(data),
  };
}

test('默认开启、展开；键名带版本且互不覆盖', () => {
  const store = memoryStorage();
  const prefs = createAttentionPreferences(() => store);
  assert.equal(prefs.enabled(), true);
  assert.equal(prefs.collapsed(), false);
  prefs.setEnabled(false);
  prefs.setCollapsed(true);
  assert.deepEqual(store.dump(), { [ATTENTION_ENABLED_KEY]: '0', [ATTENTION_COLLAPSED_KEY]: '1' });
  assert.equal(prefs.enabled(), false);
  assert.equal(prefs.collapsed(), true);
});

test('兼容 1/0 与 true/false；其他坏值回退默认', () => {
  const prefs = createAttentionPreferences(() => memoryStorage({ [ATTENTION_ENABLED_KEY]: 'false', [ATTENTION_COLLAPSED_KEY]: '1' }));
  assert.equal(prefs.enabled(), false);
  assert.equal(prefs.collapsed(), true);
  const bad = createAttentionPreferences(() => memoryStorage({ [ATTENTION_ENABLED_KEY]: 'maybe', [ATTENTION_COLLAPSED_KEY]: '[]' }));
  assert.equal(bad.enabled(), true);
  assert.equal(bad.collapsed(), false);
});

test('存储读取抛错回退默认；写入失败仍通知订阅但不抛错', () => {
  const throwing = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('quota'); } };
  let notified = 0;
  const prefs = createAttentionPreferences(() => throwing);
  prefs.subscribe(() => notified++);
  assert.equal(prefs.enabled(), true);
  assert.equal(prefs.collapsed(), false);
  assert.doesNotThrow(() => prefs.setEnabled(false));
  assert.equal(notified, 1);
  assert.equal(prefs.enabled(), false, '写入失败时本页仍应即时切换');
  const noStorage = createAttentionPreferences(() => null);
  assert.equal(noStorage.enabled(), true);
  assert.equal(noStorage.collapsed(), false);
  noStorage.setCollapsed(true);
  assert.equal(noStorage.collapsed(), true, '无存储时折叠仍应在本次页面生效');
});

test('订阅可退订，单个异常监听不阻断其他监听', () => {
  const store = memoryStorage();
  const prefs = createAttentionPreferences(() => store);
  let good = 0;
  const offBad = prefs.subscribe(() => { throw new Error('bad listener'); });
  const offGood = prefs.subscribe(() => { good++ });
  prefs.setCollapsed(true);
  assert.equal(good, 1);
  offBad();
  offGood();
  prefs.setCollapsed(false);
  assert.equal(good, 1);
});
