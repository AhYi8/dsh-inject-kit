// 侧栏「需要关注」区：包裹官方工作区浏览器，但只向它原生列表滚动容器前置
// 一个副本区块。会话行直接复用官方 SessionNodeItem，因此权限判断、上下文菜单、
// 确认框和第三方通过槽位/DOM 注入的动作都沿用官方管线。
import * as React from 'react';
import { createPortal } from 'react-dom';
import { HoverCardGroup } from '@deepseek-ai/dsh-client-ui-primitives/client';
import { SessionNodeItem } from '@deepseek-ai/dsh-client-ui-workspace/src/client/rows/Rows.tsx';
import { deriveAttention } from './derive.js';
import { attentionPreferences, createAttentionPreferences } from './prefs.js';
import './attention.css';

const SLOT = 'sidebar.workspaces';
const ATTR = 'data-dsh-inject-attention-row';
const SEAT_RECORD = Symbol.for('dsh-inject-kit.attention.seatRecord');
const ALLOWED_GROUPS = new Set(['workspace', 'workspace-tree', 'flat']);

const LABELS = {
  zh: {
    section: '需要关注',
    active: '运行与待处理',
    unread: '未读',
    collapse: '折叠需要关注',
    expand: '展开需要关注',
  },
  en: {
    section: 'Needs attention',
    active: 'Active & waiting',
    unread: 'Unread',
    collapse: 'Collapse attention',
    expand: 'Expand attention',
  },
};

function labelsFor(t) {
  let sample = '';
  try { sample = String(t?.('section.workspaces') ?? ''); } catch { /* 使用英文兜底 */ }
  return /[\u3400-\u9fff]/.test(sample) ? LABELS.zh : LABELS.en;
}

function usePreference(read) {
  return React.useSyncExternalStore(attentionPreferences.subscribe, read, read);
}

/** 原生行抛错时退回原组件，注入工具箱其他功能不受影响。 */
class AttentionBoundary extends React.Component {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error) {
    console.warn('[dsh-inject-kit] attention section failed; using the shipped workspace browser', error);
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

function compatibleProps(props) {
  return !!(props
    && typeof props.useSessions === 'function'
    && typeof props.useSessionStatus === 'function'
    && typeof props.useWorkspaces === 'function'
    && typeof props.useStore === 'function'
    && typeof props.open === 'function'
    && typeof props.useSessionAccess === 'function'
    && typeof props.usePanelInfo === 'function'
    && typeof props.useContextMenu === 'function'
    && typeof props.useContextMenuOpener === 'function'
    && typeof props.renderSlot === 'function'
    && typeof props.renderFactorySlot === 'function'
    && typeof props.requestSessionRename === 'function');
}

/**
 * 把官方树投影成两组原生行。deriveAttention 返回的数据形状与 SessionNode 对齐，
 * 这里只做显示层决策，不写入任何会话状态。
 */
function AttentionSection(props) {
  const labels = labelsFor(props.t);
  const collapsed = usePreference(attentionPreferences.collapsed);
  const list = props.useSessions((state) => state);
  const statuses = props.useSessionStatus((state) => state);
  const workspaces = props.useWorkspaces((state) => state);
  const archivedFilter = props.useStore((state) => state?.archivedFilter ?? 'default');
  const groupBy = props.useStore((state) => state?.groupBy ?? 'workspace');
  const panelActive = props.usePanelInfo((info) => info?.activePanelId !== null && info?.activePanelId !== undefined);
  const derived = React.useMemo(
    () => deriveAttention(list, statuses, workspaces),
    [list, statuses, workspaces],
  );
  const currentId = React.useMemo(() => {
    // 官方在主区域被全局面板（设置、归档管理等）占用时不标记选中行。
    if (panelActive) return undefined;
    // 与官方 currentRowSessionId 一致：正在看的若是子代理／旁路，则高亮其顶层父行。
    let current = Object.values(list?.byId ?? {}).find((row: any) => (row?.retainedBy?.mainView ?? 0) > 0);
    const seen = new Set();
    while (current && (current.origin === 'subagent' || current.origin === 'side')
      && current.parentId !== undefined && !seen.has(current.id)) {
      seen.add(current.id);
      current = list.byId?.[current.parentId];
    }
    return current?.id;
  }, [list, panelActive]);
  const now = Date.now();

  // 搜索、图标栏、仅归档筛选与其他分组插件不参与聚合区；保守地退回原生界面。
  if (!props.wide || props.searchActive || archivedFilter === 'only'
    || !ALLOWED_GROUPS.has(groupBy) || derived.counts.total === 0) return null;

  const row = (node) => (
    <div key={`attention:${node.id}`} className="dsh-attention-row" {...{ [ATTR]: node.id }}>
      <SessionNodeItem
        node={node as any}
        currentId={currentId}
        now={now}
        onOpen={props.open}
        onRenameRequest={props.requestSessionRename}
        renderSlot={props.renderSlot}
        renderFactorySlot={props.renderFactorySlot}
        useContextMenu={props.useContextMenu}
        useContextMenuOpener={props.useContextMenuOpener}
        useSessionAccess={props.useSessionAccess}
        t={props.t}
      />
    </div>
  );

  const group = (key, label, nodes) => nodes.length === 0 ? null : (
    <div className="dsh-attention-group" role="group" aria-label={`${label} ${nodes.length}`} data-dsh-inject-attention-group={key}>
      <div className="dsh-attention-groupTitle" aria-hidden="true">
        <span>{label}</span>
        <span>{nodes.length}</span>
      </div>
      {/* 官方 SessionNodeItem 的 HoverCard 以 grouped 模式依赖此 Provider；
          缺少它虽不崩溃，但悬停详情/路径/复制入口不会打开。 */}
      <HoverCardGroup className="dsh-attention-rows">{nodes.map(row)}</HoverCardGroup>
    </div>
  );

  return (
    <section className="dsh-attention" aria-label={labels.section} data-dsh-inject-attention="">
      <button
        type="button"
        className="dsh-attention-head"
        aria-expanded={!collapsed}
        aria-label={collapsed ? labels.expand : labels.collapse}
        onClick={() => attentionPreferences.setCollapsed(!collapsed)}
      >
        <span className={collapsed ? 'dsh-attention-chevron' : 'dsh-attention-chevron dsh-attention-chevronOpen'} aria-hidden="true">▸</span>
        <span className="dsh-attention-title">{labels.section}</span>
        <span className="dsh-attention-total">{derived.counts.total}</span>
      </button>
      {!collapsed && (
        <div className="dsh-attention-body">
          {group('active', labels.active, derived.active)}
          {group('unread', labels.unread, derived.unread)}
        </div>
      )}
    </section>
  );
}

/**
 * 官方 listArea 是内部滚动容器。host 只创建在本插件挂载期间，并在卸载/区域替换时
 * 连同 React portal 一起清理；不修改原生节点、类名或顺序。
 */
function AttentionPortal({ rootRef, ...props }) {
  const [target, setTarget] = React.useState(null);
  const [searchActive, setSearchActive] = React.useState(false);
  React.useEffect(() => {
    const root = rootRef.current;
    if (!root) return undefined;
    let host = null;
    const readSearch = () => {
      const input = root.querySelector('input[type="text"]');
      const next = !!(input && String(input.value ?? '').trim() !== '');
      setSearchActive((previous) => previous === next ? previous : next);
    };
    const sync = () => {
      const area = root.querySelector('[data-sidebar-list-area]');
      if (!area) {
        if (host) host.remove();
        host = null;
        setTarget((previous) => previous === null ? previous : null);
        return;
      }
      // 以 parentNode 为唯一归属判据：兼容不同 DOM 实现，也避免 isConnected
      // 与重排时序不一致时误判为“已被移除”而反复重建 host。
      if (!host || host.parentNode !== area) {
        if (host) host.remove();
        host = document.createElement('div');
        host.className = 'dsh-attention-host';
        host.setAttribute('data-dsh-inject-attention-root', '');
        area.insertBefore(host, area.firstChild);
        setTarget(host);
      }
      readSearch();
    };
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(root, { childList: true, subtree: true });
    root.addEventListener('input', readSearch, true);
    root.addEventListener('keyup', readSearch, true);
    return () => {
      observer.disconnect();
      root.removeEventListener('input', readSearch, true);
      root.removeEventListener('keyup', readSearch, true);
      if (host) host.remove();
    };
  }, [rootRef]);

  if (!target || !props.wide) return null;
  return createPortal(<AttentionSection {...props} searchActive={searchActive} />, target);
}

function Seat({ Shipped, ...props }) {
  const rootRef = React.useRef(null);
  return (
    <div ref={rootRef} className="dsh-attention-seat">
      <Shipped {...props} />
      <AttentionPortal rootRef={rootRef} {...props} />
    </div>
  );
}

function forceRerender(slots) {
  try {
    const off = slots.register({ name: SLOT, id: 'dsh-inject-kit-attention-repaint', priority: 9999 }, () => null);
    off();
  } catch { /* 下一次 store 更新仍会读取替换后的组件 */ }
}

/** 主动通知本包裹的订阅者，不依赖已进入卸载阶段的 slot.register。 */
function deactivateRecord(record) {
  if (!record.active) return;
  record.active = false;
  for (const listener of [...record.listeners]) {
    try { listener(); } catch { /* 单个订阅者异常不阻断其余卸载 */ }
  }
}

/**
 * 仅包裹活动组件引用，不注册/禁用 sidebar.workspaces 本身。
 * 关闭开关或卸载时，仅当引用仍是本插件安装的包裹器才恢复原组件。
 */
export function installAttention(ctx) {
  let slots;
  try { slots = ctx.get ? ctx.get('slots') : ctx.slots; } catch { slots = undefined; }
  if (!slots || typeof slots.entries !== 'function' || typeof slots.register !== 'function') return () => {};
  let disposed = false;
  const seated = new Map();
  let lateTimer = null;

  const restore = () => {
    let changed = false;
    for (const [entry, record] of [...seated]) {
      if (entry.component !== record.seated) continue;
      deactivateRecord(record);
      entry.component = record.original;
      if (entry[SEAT_RECORD] === record) delete entry[SEAT_RECORD];
      seated.delete(entry);
      changed = true;
    }
    return changed;
  };

  const sync = () => {
    if (disposed) return;
    if (!attentionPreferences.enabled()) {
      // SlotOutlet 读取的是 register 触发的版本快照，不是可变属性。直接写回
      // entry.component 后必须请求一次重绘，否则已挂载的 Seated 与观察器会常驻。
      if (restore()) forceRerender(slots);
      return;
    }
    const entry = slots.entries(SLOT)?.[0];
    if (!entry || typeof entry.component !== 'function' || seated.has(entry)) return;
    // 同一入口的重复安装直接复用现有记录，防止两层包裹与两个聚合区。
    if (entry[SEAT_RECORD]?.active === true) return;
    const original = entry.component;
    const Shipped = original;
    const record = { original, seated: null, active: true, listeners: new Set() };
    record.subscribe = (listener) => {
      record.listeners.add(listener);
      const offPreferences = attentionPreferences.subscribe(listener);
      return () => {
        record.listeners.delete(listener);
        offPreferences();
      };
    };
    record.getSnapshot = () => record.active && attentionPreferences.enabled();
    function Seated(props) {
      const enabled = React.useSyncExternalStore(
        record.subscribe,
        record.getSnapshot,
        record.getSnapshot,
      );
      const fallback = <Shipped {...props} />;
      if (!enabled || !compatibleProps(props)) return fallback;
      return (
        <AttentionBoundary fallback={fallback}>
          <Seat Shipped={Shipped} {...props} />
        </AttentionBoundary>
      );
    }
    Object.defineProperty(Seated, 'displayName', { value: 'InjectKitAttentionWorkspaceSeat' });
    record.seated = Seated;
    seated.set(entry, record);
    entry[SEAT_RECORD] = record;
    entry.component = Seated;
    forceRerender(slots);
  };

  sync();
  lateTimer = setTimeout(sync, 1200);
  let offSlots = null;
  let offPrefs = null;
  try { offSlots = typeof slots.subscribe === 'function' ? slots.subscribe(SLOT, sync) : null; } catch { offSlots = null; }
  offPrefs = attentionPreferences.subscribe(sync);

  return () => {
    disposed = true;
    if (lateTimer !== null) clearTimeout(lateTimer);
    if (typeof offSlots === 'function') offSlots();
    if (typeof offPrefs === 'function') offPrefs();
    for (const [entry, record] of [...seated]) {
      deactivateRecord(record);
      if (entry[SEAT_RECORD] === record) delete entry[SEAT_RECORD];
    }
    restore();
    // 即使条目已被外层插件再次包裹而无法换回原组件，也通知 slot 重读，
    // 让仍嵌在外层里的旧 Seated 看到 active=false，卸载掉 portal/observer。
    forceRerender(slots);
    seated.clear();
  };
}

export const attentionInternal = {
  ATTR,
  ALLOWED_GROUPS,
  LABELS,
  labelsFor,
  compatibleProps,
  deriveAttention,
  attentionPreferences,
  createAttentionPreferences,
  installAttention,
  AttentionBoundary,
  AttentionSection,
  AttentionPortal,
};
