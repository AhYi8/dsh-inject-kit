// dsh-inject-kit — AGENTS 预设消息归一化纯逻辑（无 peer 依赖，Host 与单测共用）。
//
// 背景：原生 dsh-agent-instructions 与插件都挂 agent/pre-step。原生在更内层运行，
// 并在压缩后或 AGENTS.md 变化时补入原生 agent-instructions（默认块或增量块）。
// 选区激活时若只是在同一批次再追加插件预设消息，最终 decision.messages 会同时
// 包含原生默认块与插件预设块，二者一并落库并送达模型。这里在瀑布最外层统一归一：
// - 移除本批次中的原生（非插件）agent-instructions；
// - 保证本批次至多一条插件预设消息，内容与当前选区快照一致；
// - 可见 surface 的末条指令已是当前预设时不再重复注入；仅当缺失、切换或压缩遮蔽后，
//   才在最后一条已认领消息之后补发一条（或替换本批次的原生块）。

export const PRESET_SOURCE_SCOPE = 'dsh-inject-kit';

// 与原生 dsh-agent-instructions 的消息内容形态对齐：优先文本段，无文本段时退回字符串。
export function textOf(message) {
  return Array.isArray(message?.content)
    ? message.content.filter((part) => part?.type === 'text').map((part) => part?.text ?? '').join('\n')
    : (typeof message?.content === 'string' ? message.content : '');
}

// 原生与插件都使用 kind='agent-instructions'；插件自有消息再以 changes.scope 区分。
export function isAgentInstructionsSource(message) {
  return message?.source?.kind === 'agent-instructions';
}

export function isPresetInstructionsMessage(message) {
  return isAgentInstructionsSource(message)
    && Array.isArray(message.source.changes)
    && message.source.changes.some((change) => change?.action === 'set'
      && change?.scope === PRESET_SOURCE_SCOPE
      && typeof change.path === 'string'
      && change.path.startsWith('preset:'));
}

function presetSource(presetName) {
  return {
    kind: 'agent-instructions',
    form: 'instructions',
    changes: [{ action: 'set', scope: PRESET_SOURCE_SCOPE, path: `preset:${presetName}` }],
  };
}

function withPresetContent(message, { desired, presetName }) {
  return {
    ...message,
    role: 'user',
    content: [{ type: 'text', text: desired }],
    source: presetSource(presetName),
  };
}

function newPresetMessage(template, { desired, presetName, createId }) {
  return withPresetContent({
    ...(template || {}),
    id: createId(),
  }, { desired, presetName });
}

/**
 * 对一步 pre-step 的最终消息做预设指令归一化。
 *
 * @param {Array<object>} messages - 瀑布返回的最终 decision.messages。
 * @param {object} options - 归一化输入。
 * @param {string} options.desired - 当前预设应送达的完整块文本（含 system-reminder 包裹）。
 * @param {Array<object>} options.history - 本步认领的原始消息（payload.messages），用于定位注入点。
 * @param {string} options.presetName - 当前预设名，写入 source.changes 路径。
 * @param {() => string} options.createId - 新消息 id 生成器（便于测试注入确定性 id）。
 * @param {object|null} [options.visibleInstructionTail] - 当前会话 surface 中最后一条可见
 *   agent-instructions 消息；null 表示已确认没有，undefined 表示宿主状态不可判定（保守按
 *   没有处理，不跳过注入）。用于避免每个步骤重复注入相同的预设块。
 * @returns {{messages: Array<object>, action: 'none'|'injected'|'updated'|'replaced-native'|'suppressed-native', removedNative: number}}
 *   messages 为归一化后的数组；无需改动时原引用返回。removedNative 记录本批次被抑制的
 *   原生 agent-instructions 条数。被替换的原生消息不保留 baseline 标记，避免原生误以为
 *   默认块已送达而在清空选区后不再补发默认指令。
 */
export function normalizePresetInstructions(messages, options) {
  const { desired, history = [], presetName, createId, visibleInstructionTail } = options;
  if (!Array.isArray(messages)) return { messages, action: 'none', removedNative: 0 };

  const ownIndexes = [];
  const foreignIndexes = [];
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index];
    if (!isAgentInstructionsSource(message)) continue;
    if (isPresetInstructionsMessage(message)) ownIndexes.push(index);
    else foreignIndexes.push(index);
  }
  const removedNative = foreignIndexes.length;
  // 当前可见 surface 的最后一条指令已经是本选区预设：本步无需再写入一份相同
  // 26K 级预设正文（历史消息仍在后续请求中），只在原生重新下发时清除其默认块。
  const visibleDesired = visibleInstructionTail != null
    && isPresetInstructionsMessage(visibleInstructionTail)
    && textOf(visibleInstructionTail) === desired;

  // 已有插件预设消息：保留第一条原位，移除其余预设重复与全部原生指令。常见于
  // 钩子顺序未如预期位于最外层时，内层已注入预设、外层又补入原生块的防御路径。
  if (ownIndexes.length > 0) {
    const anchor = ownIndexes[0];
    const current = messages[anchor];
    const unchanged = removedNative === 0
      && ownIndexes.length === 1
      && textOf(current) === desired
      && current.source.changes.length === 1
      && current.source.changes[0].action === 'set'
      && current.source.changes[0].path === `preset:${presetName}`;
    if (unchanged) return { messages, action: 'none', removedNative: 0 };
    const drop = new Set([...ownIndexes.slice(1), ...foreignIndexes]);
    const out = [];
    for (let index = 0; index < messages.length; index += 1) {
      if (index === anchor) out.push(withPresetContent(current, { desired, presetName }));
      else if (!drop.has(index)) out.push(messages[index]);
    }
    return { messages: out, action: removedNative > 0 ? 'replaced-native' : 'updated', removedNative };
  }

  // 本批次存在原生 agent-instructions（压缩后重建基线、AGENTS.md 更新等）：在第一条
  // 原生消息的位置替换为插件自有消息，并移除其余原生块，模型只看到当前选区预设。
  if (foreignIndexes.length > 0) {
    if (visibleDesired) {
      // 历史中已有相同预设块：只清除本批次原生块，不重复注入预设正文。
      const drop = new Set(foreignIndexes);
      return {
        messages: messages.filter((_, index) => !drop.has(index)),
        action: 'suppressed-native',
        removedNative,
      };
    }
    const anchor = foreignIndexes[0];
    const drop = new Set(foreignIndexes);
    const out = [];
    for (let index = 0; index < messages.length; index += 1) {
      if (index === anchor) {
        out.push(newPresetMessage(messages[index], { desired, presetName, createId }));
      } else if (!drop.has(index)) {
        out.push(messages[index]);
      }
    }
    return { messages: out, action: 'replaced-native', removedNative };
  }

  // 本批次既无原生也无插件指令：沿用既有注入点，在最后一条本步认领消息之后插入。
  // 可见 surface 已有同一预设时跳过：DSH 每轮重发历史，无需每步重复落库相同正文。
  if (visibleDesired) return { messages, action: 'none', removedNative: 0 };
  const template = messages.findLast((message) => message?.role === 'user') || messages[messages.length - 1];
  const lastClaimedIndex = messages.findLastIndex((message) => history.includes(message));
  const desiredMessage = newPresetMessage(template, { desired, presetName, createId });
  return {
    messages: messages.toSpliced(lastClaimedIndex + 1, 0, desiredMessage),
    action: 'injected',
    removedNative: 0,
  };
}
