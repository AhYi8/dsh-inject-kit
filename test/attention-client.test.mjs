// 客户端集成（非交互）：加载真实构建产物，在 Node/静态 DOM 中验证生命周期、
// 原生行复用、可见性、折叠与双语标签。不启动浏览器或桌面窗口。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { parseHTML } from 'linkedom';

const { window: domWindow } = parseHTML('<!doctype html><html><head></head><body></body></html>');
for (const key of ['window', 'document', 'navigator', 'Node', 'Element', 'HTMLElement', 'Event', 'CustomEvent', 'MutationObserver']) {
  if (domWindow[key] !== undefined) {
    Object.defineProperty(globalThis, key, { value: domWindow[key], configurable: true, writable: true });
  }
}
if (!globalThis.window.matchMedia) globalThis.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
if (!globalThis.window.location) globalThis.window.location = { protocol: 'http:', hostname: 'localhost', href: 'http://localhost/' };

const require = createRequire(import.meta.url);

// 官方 primitives 的发布产物只注册到浏览器 ModuleLoader。本测试只验证本插件与
// 官方 Rows 的渲染契约，因此给 primitives 提供最小语义替身，不启动浏览器运行时。
function primitivesFixture() {
  const cache = new Map();
  const component = (name) => {
    if (!cache.has(name)) {
      const Stub = React.forwardRef(function PrimitiveStub(props, ref) {
        const { children, ...rest } = props;
        if (name === 'StateDot') return React.createElement('span', { 'data-state': rest.state });
        if (name === 'HoverCardGroup') return React.createElement('div', { className: rest.className }, children);
        if (name === 'HoverCard' || name === 'Tooltip') return children && name === 'Tooltip' ? children : rest.anchor;
        return React.createElement('span', { ref, 'data-primitive': name }, children);
      });
      cache.set(name, Stub);
    }
    return cache.get(name);
  };
  return new Proxy({
    relativeTime: () => ({ unit: 'now', n: 0 }),
    useHoverMarquee: () => ({ onPointerEnter() {}, onPointerLeave() {} }),
    useRowDragPreview: () => ({ start() {}, clear() { return false; } }),
  }, {
    get(target, key) {
      if (typeof key !== 'string') return undefined;
      return Object.hasOwn(target, key) ? target[key] : component(key);
    },
  });
}
const primitives = primitivesFixture();

function loadPlugin() {
  const source = fs.readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
  let definition = null;
  const sandbox = {
    window: { __ModuleLoader__: { load: (value) => { definition = value; } } },
    console,
    setTimeout,
    clearTimeout,
  };
  Object.defineProperty(sandbox, 'localStorage', { get: () => globalThis.localStorage, configurable: true });
  Object.defineProperty(sandbox, 'document', { get: () => globalThis.document, configurable: true });
  Object.defineProperty(sandbox, 'MutationObserver', { get: () => globalThis.MutationObserver, configurable: true });
  vm.runInNewContext(source, sandbox, { filename: 'lib/client.js' });
  assert.equal(definition.id, 'dsh-inject-kit');
  return definition.factory((name) => {
    if (name === 'react-dom') return require('react-dom');
    if (name === 'react-dom/client') return require('react-dom/client');
    if (name === '@deepseek-ai/dsh-client-ui-primitives/client') return primitives;
    return require(name);
  });
}

const plugin = loadPlugin();
const internals = plugin.__internal;

function memoryStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (key) => data.has(key) ? data.get(key) : null,
    setItem: (key, value) => data.set(key, String(value)),
    clear() { data.clear(); },
  };
}

test('构建产物保留注入工具箱原导出并增加聚合层内部工具；运行时不依赖开发包映射', () => {
  assert.equal(typeof plugin.apply, 'function');
  assert.deepEqual([...plugin.inject], ['slots', 'locale', 'uiConversation']);
  assert.equal(typeof internals.selectedPresetId, 'function');
  assert.equal(typeof internals.installAttention, 'function');
  assert.equal(typeof internals.installAttentionStyles, 'function');
  assert.equal(typeof internals.AttentionSection, 'function');
  assert.equal(typeof internals.AttentionBoundary, 'function');
  assert.equal(typeof internals.deriveAttention, 'function');
});

test('包裹生命周期：按开关包裹／恢复，卸载恢复；不覆盖后续安装的外层包裹', () => {
  Object.defineProperty(globalThis, 'localStorage', { value: memoryStorage(), configurable: true });
  const makeSlots = () => {
    const entry = { component: function Original() { return null; } };
    const original = entry.component;
    const state = { registerCalls: 0 };
    return {
      entry, original, state,
      slots: {
        entries: (name) => name === 'sidebar.workspaces' ? [entry] : [],
        subscribe: () => () => {},
        register: () => { state.registerCalls++; return () => {}; },
      },
    };
  };
  const first = makeSlots();
  const dispose = internals.installAttention({ get: () => first.slots });
  assert.notEqual(first.entry.component, first.original);
  assert.equal(first.entry.component.displayName, 'InjectKitAttentionWorkspaceSeat');
  const initialRepaints = first.state.registerCalls;
  // 同一条目已装就不再叠第二层。
  const wrapped = first.entry.component;
  const disposeDuplicate = internals.installAttention({ get: () => first.slots });
  assert.equal(first.entry.component, wrapped, '重复安装必须复用已有包裹');
  disposeDuplicate();
  assert.equal(first.entry.component, wrapped, '重复安装的清理不能拆掉原安装');
  internals.attentionPreferences.setEnabled(false);
  assert.equal(first.entry.component, first.original);
  assert.ok(first.state.registerCalls > initialRepaints, '写回原组件后必须触发 slot 版本重绘');
  const afterDisableRepaints = first.state.registerCalls;
  internals.attentionPreferences.setEnabled(true);
  assert.notEqual(first.entry.component, first.original);
  assert.notEqual(first.entry.component, wrapped, '重新启用应为当前原生组件建立新包裹');
  assert.ok(first.state.registerCalls > afterDisableRepaints, '重新启用后应通知原生渲染器读取新包裹');
  const beforeDispose = first.state.registerCalls;
  dispose();
  assert.equal(first.entry.component, first.original);
  assert.ok(first.state.registerCalls > beforeDispose, '卸载写回后必须触发 slot 版本重绘');

  internals.attentionPreferences.setEnabled(true);
  const second = makeSlots();
  const disposeSecond = internals.installAttention({ get: () => second.slots });
  const ours = second.entry.component;
  function Outer(props) { return React.createElement(ours, props); }
  second.entry.component = Outer;
  internals.attentionPreferences.setEnabled(false);
  internals.attentionPreferences.setEnabled(true);
  assert.equal(second.entry.component, Outer, '外层插件接管后不能重复叠加一层');
  const beforeOuterDispose = second.state.registerCalls;
  disposeSecond();
  assert.equal(second.entry.component, Outer, '不能抹掉之后安装的外层插件');
  assert.ok(second.state.registerCalls > beforeOuterDispose, '被外层包裹时卸载仍须通知其重绘以停用旧 portal');
});

test('所需官方属性不齐时直接透传原生组件形态；错误边界有安全回退', () => {
  assert.equal(internals.compatibleProps(null), false);
  const required = ['useSessions', 'useSessionStatus', 'useWorkspaces', 'useStore', 'usePanelInfo', 'open', 'useSessionAccess', 'useContextMenu', 'useContextMenuOpener', 'renderSlot', 'renderFactorySlot', 'requestSessionRename'];
  const props = Object.fromEntries(required.map((key) => [key, () => {}]));
  assert.equal(internals.compatibleProps(props), true);
  assert.equal(internals.compatibleProps({ ...props, open: undefined }), false);
  assert.equal(internals.AttentionBoundary.getDerivedStateFromError(new Error('boom')).failed, true);
  const boundary = new internals.AttentionBoundary({ fallback: React.createElement('aside', null, 'native'), children: React.createElement('div') });
  assert.equal(renderToStaticMarkup(boundary.render()), '<div></div>');
  boundary.state = { failed: true };
  assert.equal(renderToStaticMarkup(boundary.render()), '<aside>native</aside>');
});

function propsFor(overrides = {}) {
  const rows = [
    { id: 'run', title: '运行任务', blank: false, running: true, updatedAt: 100 },
    { id: 'done', title: '结束未读', blank: false, running: false, updatedAt: 200 },
    { id: 'idle', title: '普通空闲', blank: false, running: false, updatedAt: 300 },
  ];
  const list = { ids: rows.map((row) => row.id), byId: Object.fromEntries(rows.map((row) => [row.id, row])), projectionsBySession: {} };
  const statuses = new Map([
    ['run', { running: true, completionUnread: false }],
    ['done', { running: false, completionUnread: true, completionFailed: true }],
    ['idle', { running: false, completionUnread: false }],
  ]);
  const workspaces = { phase: 'ready', state: 'ready', items: [], archivedSessionIds: [], pinnedSessionIds: [] };
  const ui = { groupBy: 'workspace', archivedFilter: 'default' };
  return {
    wide: true, searchActive: false,
    useSessions: (select) => select(list),
    useSessionStatus: (select) => select(statuses),
    useWorkspaces: (select) => select(workspaces),
    useStore: (select) => select(ui),
    usePanelInfo: (select) => select({ activePanelId: null }),
    open: () => {}, requestSessionRename: () => {},
    renderSlot: () => null, renderFactorySlot: () => null,
    useContextMenu: () => ({ getTriggerProps: () => ({}) }),
    useContextMenuOpener: () => false,
    useSessionAccess: () => true,
    t: (key) => key === 'section.workspaces' ? '工作区' : key,
    ...overrides,
    list, statuses, ui,
  };
}

function render(props) {
  return renderToStaticMarkup(React.createElement(internals.AttentionSection, props));
}

test('聚合区渲染：中文标题、两组、计数、待交互优先与失败未读；原生行结构/标记保留', () => {
  Object.defineProperty(globalThis, 'localStorage', { value: memoryStorage(), configurable: true });
  const base = propsFor();
  base.useSessionStatus = (select) => select(new Map([
    ['run', { running: true }],
    ['done', { completionUnread: true, completionFailed: true }],
    ['idle', {}],
  ]));
  const html = render(base);
  assert.match(html, /data-dsh-inject-attention=""/);
  assert.match(html, /aria-expanded="true"/);
  assert.match(html, /需要关注/);
  assert.match(html, /运行与待处理/);
  assert.match(html, />未读</);
  assert.ok(html.indexOf('data-dsh-inject-attention-group="active"') < html.indexOf('data-dsh-inject-attention-group="unread"'));
  assert.match(html, /data-dsh-inject-attention-row="run"/);
  assert.match(html, /data-dsh-inject-attention-row="done"/);
  assert.doesNotMatch(html, /data-dsh-inject-attention-row="idle"/);
  assert.match(html, /data-row-key="session:run"/);
  assert.match(html, /data-row-key="session:done"/);
  assert.match(html, /data-state="error"/, '失败未读沿用原生红色状态点');
  assert.equal((html.match(/data-row-key="session:run"/g) ?? []).length, 1);
});

test('聚合区渲染：英文标签、折叠只留标题，折叠偏好跨渲染保留', () => {
  const storage = memoryStorage();
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true });
  const props = propsFor({ t: (key) => key === 'section.workspaces' ? 'Workspaces' : key });
  let html = render(props);
  assert.match(html, /Needs attention/);
  assert.match(html, /Active &amp; waiting/);
  internals.attentionPreferences.setCollapsed(true);
  html = render(props);
  assert.match(html, /aria-expanded="false"/);
  assert.match(html, /Needs attention/);
  assert.doesNotMatch(html, /data-dsh-inject-attention-group/);
  assert.doesNotMatch(html, /data-dsh-inject-attention-row/);
});

test('全局面板打开时取消镜像行选中态，返回会话后恢复；查看子代理时高亮顶层父行', () => {
  Object.defineProperty(globalThis, 'localStorage', { value: memoryStorage(), configurable: true });
  const props = propsFor();
  props.list.byId.run.retainedBy = { mainView: 1 };
  let html = render(props);
  const rowHtml = (html.match(/<div data-row-key="session:run"[\s\S]*?<\/div>/) ?? [''])[0];
  assert.match(rowHtml, /aria-selected="true"/);
  props.usePanelInfo = (select) => select({ activePanelId: 'settings' });
  html = render(props);
  assert.doesNotMatch(html, /aria-selected="true"/, '全局面板打开时不应保留旧选中标记');
  // 主视图是子代理时，官方会把选中标记落在其顶层父行。
  delete props.list.byId.run.retainedBy;
  props.list.ids.push('child');
  props.list.byId.child = { id: 'child', title: '子代理', blank: false, origin: 'subagent', parentId: 'run', running: false, updatedAt: 50 };
  props.list.byId.child.retainedBy = { mainView: 1 };
  props.usePanelInfo = (select) => select({ activePanelId: null });
  html = render(props);
  const parentRow = (html.match(/<div data-row-key="session:run"[\s\S]*?<\/div>/) ?? [''])[0];
  assert.match(parentRow, /aria-selected="true"/);
});

test('聚合区可见性：图标栏、非空搜索、仅归档、其他分组与空内容均不渲染', () => {
  Object.defineProperty(globalThis, 'localStorage', { value: memoryStorage(), configurable: true });
  for (const overrides of [{ wide: false }, { searchActive: true }]) {
    assert.equal(render(propsFor(overrides)), '');
  }
  const onlyArchived = propsFor();
  onlyArchived.useStore = (select) => select({ groupBy: 'workspace', archivedFilter: 'only' });
  assert.equal(render(onlyArchived), '');
  const unknownGroup = propsFor();
  unknownGroup.useStore = (select) => select({ groupBy: 'tag', archivedFilter: 'default' });
  assert.equal(render(unknownGroup), '');
  assert.equal(render(propsFor({ useSessionStatus: (select) => select(new Map([['run', { running: false }], ['done', {}]])) })), '');
  // 单列表和树分组在展开的普通浏览状态都显示。
  for (const groupBy of ['flat', 'workspace-tree']) {
    const props = propsFor();
    props.useStore = (select) => select({ groupBy, archivedFilter: 'default' });
    assert.match(render(props), /data-dsh-inject-attention=""/);
  }
});

test('归档管理器隐藏属性只作用于下方原生列表，聚合镜像保留原生行标记并有样式覆盖', () => {
  const source = fs.readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
  // 从实际注入的 style.textContent 断言，避免把 JS 字符串转义误当成 CSS。
  const removeStyles = internals.installAttentionStyles();
  const styleElement = globalThis.document.getElementById('dsh-inject-kit-attention-styles');
  const css = styleElement?.textContent ?? '';
  assert.match(css, /\.dsh-attention-host \[data-row-key\^="session:"\]\[data-dsham-workspace-hidden=true\][\s\S]*?display:\s*flex\s*!important/);
  assert.match(css, /\.dsh-attention-host \[data-row-key\^="session:"\]\[data-dsham-favorites-hidden=true\][\s\S]*?display:\s*flex\s*!important/);
  assert.ok(source.includes('require("@deepseek-ai/dsh-client-ui-primitives/client")'), '原生行仍由宿主 primitives 渲染');
  removeStyles();
  assert.equal(globalThis.document.getElementById('dsh-inject-kit-attention-styles'), null, '卸载样式 effect 后不应残留 style');
});

test('DOM 挂载：host 插在原生列表最前，不移动原生节点；卸载后 host 清理、原生节点保留', async () => {
  Object.defineProperty(globalThis, 'localStorage', { value: memoryStorage(), configurable: true });
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  const previousObserver = globalThis.MutationObserver;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  // linkedom 的 MutationObserver 对 React portal 子树会同步重入；本用例只验证
  // 初次挂载、插入位置与卸载清理，用无操作观察器替代，真实浏览器仍用原生实现。
  globalThis.MutationObserver = class { observe() {} disconnect() {} };
  const { createRoot } = require('react-dom/client');
  const { act } = React;
  const nativeRoot = document.createElement('div');
  nativeRoot.innerHTML = '<div data-sidebar-list-area=""><div data-native-row="keep">原生行</div></div>';
  const area = nativeRoot.querySelector('[data-sidebar-list-area]');
  const nativeRow = area.firstElementChild;
  const mountPoint = document.createElement('div');
  document.body.appendChild(nativeRoot);
  document.body.appendChild(mountPoint);
  const root = createRoot(mountPoint);
  try {
    await act(async () => {
      root.render(React.createElement(internals.AttentionPortal, { rootRef: { current: nativeRoot }, ...propsFor() }));
    });
    const host = area.querySelector('[data-dsh-inject-attention-root]');
    assert.ok(host, '应创建挂载 host');
    assert.equal(area.firstElementChild, host, '聚合区必须位于原生列表之前');
    assert.equal(host.nextElementSibling, nativeRow, '原生节点不被移动或替换');
    assert.match(host.innerHTML, /需要关注/);
    assert.match(host.innerHTML, /data-row-key="session:run"/);
    assert.match(host.innerHTML, /data-row-key="session:done"/);
    await act(async () => { root.unmount(); });
    assert.equal(area.querySelector('[data-dsh-inject-attention-root]'), null, '卸载后不残留 portal');
    assert.equal(area.firstElementChild, nativeRow);
  } finally {
    nativeRoot.remove();
    mountPoint.remove();
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
    globalThis.MutationObserver = previousObserver;
  }
});

test('卸载不依赖 slot.register：即使清理阶段 register 抛 INACTIVE_EFFECT，也主动通知并移除 portal', async () => {
  Object.defineProperty(globalThis, 'localStorage', { value: memoryStorage(), configurable: true });
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  const previousObserver = globalThis.MutationObserver;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.MutationObserver = class { observe() {} disconnect() {} };
  const { createRoot } = require('react-dom/client');
  const { act } = React;
  let unloading = false;
  let repaintAttempts = 0;
  function Shipped() {
    return React.createElement('div', { 'data-sidebar-list-area': '' }, React.createElement('div', { 'data-native-row': 'keep' }, '原生行'));
  }
  const entry = { component: Shipped };
  const slots = {
    entries: (name) => name === 'sidebar.workspaces' ? [entry] : [],
    subscribe: () => () => {},
    register: () => {
      repaintAttempts += 1;
      if (unloading) throw new Error('INACTIVE_EFFECT');
      return () => {};
    },
  };
  const dispose = internals.installAttention({ get: () => slots });
  const mount = document.createElement('div');
  document.body.appendChild(mount);
  const root = createRoot(mount);
  try {
    await act(async () => { root.render(React.createElement(entry.component, propsFor())); });
    const area = mount.querySelector('[data-sidebar-list-area]');
    assert.ok(area.querySelector('[data-dsh-inject-attention-root]'));
    assert.match(area.innerHTML, /需要关注/);
    const attemptsBefore = repaintAttempts;
    unloading = true;
    await act(async () => { dispose(); });
    assert.equal(entry.component, Shipped, '组件引用仍应写回原组件');
    assert.ok(repaintAttempts > attemptsBefore, '仍应尽力请求 slot 重绘');
    assert.equal(mount.querySelector('[data-dsh-inject-attention-root]'), null, '即使重绘注册失败，旧 portal 也必须主动卸载');
    assert.equal(mount.querySelector('.dsh-attention'), null);
    assert.match(mount.innerHTML, /data-native-row="keep"/, '原生行保留');
    await act(async () => { root.unmount(); });
  } finally {
    mount.remove();
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
    globalThis.MutationObserver = previousObserver;
  }
});
