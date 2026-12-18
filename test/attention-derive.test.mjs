// 侧栏「需要关注」纯推导回归：只验证状态与排序，不访问桌面界面。
import test from 'node:test';
import assert from 'node:assert/strict';
import { deriveAttention } from '../src/client/attention/derive.js';

const s = (id, extra = {}) => ({ id, title: id, blank: false, running: false, updatedAt: 0, ...extra });
const list = (rows, projections = {}) => ({
  ids: rows.map((row) => row.id),
  byId: Object.fromEntries(rows.map((row) => [row.id, row])),
  projectionsBySession: projections,
});

test('活动三类：待交互先于普通运行，活动优先于未读且不重复', () => {
  const statuses = new Map([
    ['approval', { pendingInteraction: { kind: 'approval' }, completionUnread: true }],
    ['plan', { pendingInteraction: { kind: 'plan-review' } }],
    ['question', { pendingInteraction: { kind: 'question' } }],
    ['run', { running: true, completionUnread: true }],
  ]);
  const rows = [s('run', { updatedAt: 900 }), s('question', { updatedAt: 100 }), s('approval', { updatedAt: 200 }), s('plan', { updatedAt: 300 })];
  const result = deriveAttention(list(rows), statuses);
  assert.deepEqual(result.active.map((row) => row.id), ['plan', 'approval', 'question', 'run']);
  assert.deepEqual(result.unread, []);
  assert.deepEqual(result.counts, { active: 4, unread: 0, total: 4 });
});

test('未读全收：正常、失败、取消与手动未读均来自官方 completionUnread', () => {
  const statuses = new Map([
    ['ok', { completionUnread: true }],
    ['failed', { completionUnread: true, completionFailed: true }],
    ['cancel', { completionUnread: true }],
    ['manual', { completionUnread: true }],
    ['read', { completionUnread: false, completionFailed: true }],
  ]);
  const rows = ['ok', 'failed', 'cancel', 'manual', 'read'].map((id, i) => s(id, { updatedAt: i * 100 }));
  const result = deriveAttention(list(rows), statuses);
  assert.deepEqual(result.active, []);
  assert.deepEqual(result.unread.map((row) => row.id), ['manual', 'cancel', 'failed', 'ok']);
  assert.equal(result.unread.find((row) => row.id === 'failed').failed, true);
  assert.equal(result.unread.find((row) => row.id === 'read'), undefined);
});

test('待交互对象也接受字符串 kind；未知 kind 不冒充需人工处理', () => {
  const statuses = new Map([
    ['str', { pendingInteraction: 'question' }],
    ['unknown', { pendingInteraction: 'future-kind', completionUnread: true }],
  ]);
  const result = deriveAttention(list([s('str'), s('unknown')]), statuses);
  assert.deepEqual(result.active.map((row) => row.id), ['str']);
  assert.equal(result.active[0].pendingInteraction, 'question');
  assert.deepEqual(result.unread.map((row) => row.id), ['unknown']);
});

test('子代理活动逐层汇总到顶层主会话，子代理本身不成为行', () => {
  const rows = [
    s('parent', { updatedAt: 10 }),
    s('child', { parentId: 'parent', origin: 'subagent' }),
    s('grandchild', { parentId: 'child', origin: 'subagent', running: true }),
    s('pending-child', { parentId: 'parent', origin: 'subagent' }),
  ];
  const projections = {
    parent: { values: { subagentCatalog: [{ id: 'child' }, { id: 'pending-child' }] } },
    child: { values: { subagentCatalog: [{ id: 'grandchild' }] } },
  };
  const statuses = new Map([['pending-child', { pendingInteraction: { kind: 'approval' } }]]);
  const result = deriveAttention(list(rows, projections), statuses);
  assert.deepEqual(result.active.map((row) => row.id), ['parent']);
  assert.equal(result.active[0].runningSubagentCount, 1, '只有真正 running 的后代计入运行中子代理');
  assert.equal(result.active[0].pendingInteraction, 'approval', '待审批子代理让父行沿用官方等待状态');
  assert.equal(result.active.some((row) => row.id === 'child'), false);
});

test('仅等待审批的子代理：父会话进入待处理，不误报为“子智能体运行中”', () => {
  const rows = [s('parent', { updatedAt: 1 }), s('child', { parentId: 'parent', origin: 'subagent' })];
  const projections = { parent: { values: { subagentCatalog: [{ id: 'child' }] } } };
  const statuses = new Map([['child', { running: false, pendingInteraction: { kind: 'approval' } }]]);
  const result = deriveAttention(list(rows, projections), statuses);
  assert.deepEqual(result.active.map((row) => row.id), ['parent']);
  assert.equal(result.active[0].runningSubagentCount, 0);
  assert.equal(result.active[0].running, false);
  assert.equal(result.active[0].pendingInteraction, 'approval');
});

test('多个后代同时等待时沿用审批优先于计划确认、再优先于回答的次序', () => {
  const rows = [
    s('parent'),
    s('ask', { parentId: 'parent', origin: 'subagent' }),
    s('plan', { parentId: 'parent', origin: 'subagent' }),
    s('approve', { parentId: 'parent', origin: 'subagent' }),
  ];
  const statuses = new Map([
    ['ask', { pendingInteraction: { kind: 'question' } }],
    ['plan', { pendingInteraction: { kind: 'plan-review' } }],
    ['approve', { pendingInteraction: { kind: 'approval' } }],
  ]);
  const result = deriveAttention(list(rows), statuses);
  assert.equal(result.active.find((row) => row.id === 'parent').pendingInteraction, 'approval');
});

test('只有摘要 parentId、没有目录投影时也能汇总；循环祖先不导致死循环', () => {
  const rows = [
    s('root'), s('a', { parentId: 'root', origin: 'subagent', running: true }),
    s('b', { parentId: 'a', origin: 'subagent', running: true }),
    s('c', { parentId: 'b', origin: 'subagent' }), s('cycle', { parentId: 'cycle', origin: 'subagent', running: true }),
  ];
  const rowsWithLoop = [rows[0], { ...rows[0], id: 'root', parentId: 'c' }, ...rows.slice(1)];
  const result = deriveAttention(list(rowsWithLoop), new Map());
  assert.deepEqual(result.active.map((row) => row.id), ['root']);
  assert.equal(result.active[0].runningSubagentCount, 2);
});

test('排除归档、空白草稿、子代理与旁路会话，不看标题前缀猜测', () => {
  const rows = [
    s('keep', { title: 'subagent-looking title but ordinary' }),
    s('archived'), s('blank', { blank: true }), s('child', { origin: 'subagent', running: true }), s('side', { origin: 'side', running: true }),
  ];
  const statuses = new Map(rows.map((row) => [row.id, { running: true }]));
  const result = deriveAttention(list(rows), statuses, { archivedSessionIds: ['archived'] });
  assert.deepEqual(result.active.map((row) => row.id), ['keep']);
});

test('旁路/回退会话记录父会话时不把活动错误汇总给父会话；回退会话按官方规则仍是顶层可见行', () => {
  const rows = [
    s('parent'),
    s('side', { parentId: 'parent', origin: 'side', running: true }),
    s('rewind', { parentId: 'parent', origin: 'rewind', running: true }),
  ];
  const result = deriveAttention(list(rows), new Map());
  assert.deepEqual(result.active.map((row) => row.id), ['rewind']);
  assert.equal(result.active.find((row) => row.id === 'parent'), undefined);
  assert.deepEqual(result.unread, []);
});

test('无工作区归属概念也不影响收录；无标题不回退目录名，状态缺失与非法时间有兜底', () => {
  const rows = [
    { id: 'ungrouped', title: '', displayTitle: '显示标题', running: true },
    { id: 'bad', title: 'bad', updatedAt: Number.NaN, completedUnknown: true },
    null,
  ];
  const result = deriveAttention({ ids: ['ungrouped', 'bad', 'missing'], byId: { ungrouped: rows[0], bad: rows[1] } }, new Map());
  assert.deepEqual(result.active.map((row) => row.id), ['ungrouped']);
  assert.equal(result.active[0].title, '', '交给原生行显示本地化“未命名会话”');
  assert.equal(result.active[0].updatedAt, 0);
  assert.equal(result.unread.length, 0);
});

test('缺省状态回退摘要 running；归档集合为空等边界稳定', () => {
  assert.deepEqual(deriveAttention(undefined, undefined).counts, { active: 0, unread: 0, total: 0 });
  assert.deepEqual(deriveAttention(list([s('r', { running: true })]), undefined).active.map((row) => row.id), ['r']);
  assert.deepEqual(deriveAttention(list([s('x')]), new Map(), { archivedSessionIds: null }).counts.total, 0);
});

test('未读与运行分别按最近活动倒序，同时间按 ID 稳定排序，不改入参', () => {
  const rows = [s('b', { updatedAt: 5 }), s('a', { updatedAt: 5 }), s('new', { updatedAt: 9 })];
  const statuses = new Map(rows.map((row) => [row.id, { completionUnread: true }]));
  const snapshot = JSON.stringify(rows);
  const first = deriveAttention(list(rows), statuses);
  const second = deriveAttention(list(rows), statuses);
  assert.deepEqual(first.unread.map((row) => row.id), ['new', 'a', 'b']);
  assert.deepEqual(second.unread.map((row) => row.id), ['new', 'a', 'b']);
  assert.equal(JSON.stringify(rows), snapshot);
});

test('普通运行也按最近活动排序，且已有官方直接子代理计数与递归结果一致', () => {
  const rows = [s('old', { updatedAt: 1 }), s('new', { updatedAt: 50 })];
  const result = deriveAttention(list(rows), new Map([['old', { running: true }], ['new', { running: true }]]));
  assert.deepEqual(result.active.map((row) => row.id), ['new', 'old']);
  assert.deepEqual(result.active.map((row) => row.runningSubagentCount), [0, 0]);
});
