// 「需要关注」聚合区的纯状态推导。
// 输入全部来自官方会话列表与宿主共享状态，不读写会话、不持久化未读。
// 本文件保持无 React / DOM 依赖，Node 单测可直接导入。

const PENDING_KINDS = new Set(['approval', 'plan-review', 'question']);
const PENDING_PRIORITY = { approval: 0, 'plan-review': 1, question: 2 };

function earlierPending(current, candidate) {
  if (candidate === undefined) return current;
  if (current === undefined) return candidate;
  return PENDING_PRIORITY[candidate] < PENDING_PRIORITY[current] ? candidate : current;
}

function asSet(value) {
  return value instanceof Set ? value : new Set(Array.isArray(value) ? value : []);
}

function statusGetter(statuses) {
  if (typeof statuses?.get === 'function') return (id) => statuses.get(id);
  return (id) => statuses?.[id];
}

function pendingKind(value) {
  const kind = typeof value === 'string' ? value : value?.kind;
  return PENDING_KINDS.has(kind) ? kind : undefined;
}

function childrenIndex(list) {
  const children = new Map();
  const add = (parent, child) => {
    if (typeof parent !== 'string' || typeof child !== 'string' || parent === child) return;
    let set = children.get(parent);
    if (!set) children.set(parent, (set = new Set()));
    set.add(child);
  };
  for (const row of Object.values(list?.byId ?? {})) {
    // 只把真正的子代理计入活动汇总。side／rewind 也会记录父会话，
    // 但它们是独立会话，不能把父会话误标为仍在运行。
    if (row?.origin === 'subagent' && typeof row.parentId === 'string') add(row.parentId, row.id);
  }
  for (const [parent, projection] of Object.entries(list?.projectionsBySession ?? {})) {
    for (const child of projection?.values?.subagentCatalog ?? []) add(parent, child?.id);
  }
  return children;
}

/**
 * 分别统计主会话下真正运行中的后代与后代待交互类型。
 * 两者必须分开：runningSubagentCount 会被原生行显示为“N 个子智能体运行中”，
 * 等待审批的子代理不能冒充运行中；但两类后代都应让父会话进入关注区。
 * seen 集合同时防止坏数据里的环导致无限递归。
 */
function descendantActivity(id, children, list, getStatus) {
  const seen = new Set([id]);
  let running = 0;
  let pending;
  const visit = (current) => {
    for (const childId of children.get(current) ?? []) {
      if (seen.has(childId)) continue;
      seen.add(childId);
      const child = list.byId?.[childId];
      const status = getStatus(childId);
      if ((status?.running ?? child?.running) === true) running += 1;
      pending = earlierPending(pending, pendingKind(status?.pendingInteraction));
      visit(childId);
    }
  };
  visit(id);
  return { running, pending };
}

/**
 * 把官方会话摘要和状态表投影为两组原生 SessionNode。
 * @param {object} list 官方 SessionListState 快照。
 * @param {Map|object} statuses 官方 useSessionStatus 快照。
 * @param {{archivedSessionIds?: Iterable<string>, pinnedSessionIds?: Iterable<string>}} rowState 官方行状态。
 * @returns {{active: object[], unread: object[], counts: {active: number, unread: number, total: number}}}
 */
export function deriveAttention(list, statuses, rowState = {}) {
  const getStatus = statusGetter(statuses);
  const archived = asSet(rowState.archivedSessionIds);
  const pinned = asSet(rowState.pinnedSessionIds);
  const summaries = list?.byId ?? {};
  const ids = Array.isArray(list?.ids) ? list.ids : Object.keys(summaries);
  const children = childrenIndex(list);
  const active = [];
  const unread = [];
  const seenIds = new Set();

  for (const id of ids) {
    if (seenIds.has(id)) continue;
    seenIds.add(id);
    const session = summaries[id];
    if (!session || id === undefined || id === null) continue;
    // 与官方 workspace browser 的可见性规则一致：旁路/子代理不成独立行，
    // 空白草稿与归档行不参与；子代理活动只通过 runningSubagentCount 汇总给祖先。
    if (session.origin === 'subagent' || session.origin === 'side') continue;
    if (session.blank === true || archived.has(id)) continue;

    const status = getStatus(id);
    const pendingInteraction = pendingKind(status?.pendingInteraction);
    const running = (status?.running ?? session.running) === true;
    const descendants = descendantActivity(id, children, list, getStatus);
    const pendingFromSubtree = earlierPending(pendingInteraction, descendants.pending);
    const completed = status?.completionUnread === true;
    const node = {
      id,
      // 与官方 tree.sessionTitle 一致：未命名历史保持空串，由原生行统一显示
      // 本地化的“未命名会话”；不能回退到目录名或 Session ID。
      title: typeof session.title === 'string' ? session.title.trim() : '',
      blank: false,
      running,
      runningSubagentCount: descendants.running,
      completed,
      failed: completed && status?.completionFailed === true,
      pinned: pinned.has(id),
      archived: false,
      updatedAt: Number.isFinite(session.updatedAt) ? session.updatedAt : 0,
      ...(typeof session.cwd === 'string' && session.cwd.length > 0 ? { cwd: session.cwd } : {}),
      ...(pendingFromSubtree === undefined ? {} : { pendingInteraction: pendingFromSubtree }),
    };

    if (pendingFromSubtree !== undefined) {
      active.push({ node, tier: 0 });
    } else if (running || descendants.running > 0) {
      active.push({ node, tier: 1 });
    } else if (completed) {
      unread.push(node);
    }
  }

  const byRecency = (a, b) => (b.node ?? b).updatedAt - (a.node ?? a).updatedAt;
  const byIdOrder = (a, b) => String(a.node?.id ?? a.id).localeCompare(String(b.node?.id ?? b.id));
  active.sort((a, b) => a.tier - b.tier || byRecency(a, b) || byIdOrder(a, b));
  unread.sort((a, b) => byRecency(a, b) || byIdOrder(a, b));
  const activeNodes = active.map((entry) => entry.node);
  return {
    active: activeNodes,
    unread,
    counts: { active: activeNodes.length, unread: unread.length, total: activeNodes.length + unread.length },
  };
}
