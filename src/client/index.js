// dsh-inject-kit 客户端唯一入口：保留原工厂行为，并在同一生命周期中安装
// 侧栏「需要关注」聚合区。最终由 scripts/build.mjs 打包为 lib/client.js。
import { createLegacyPlugin } from './legacy.js';
import { installAttention, attentionInternal as layerInternal } from './attention/index.tsx';
import { attentionInternal as prefInternal } from './attention/prefs.js';
import { deriveAttention } from './attention/derive.js';

export function createPlugin(require) {
  const plugin = createLegacyPlugin(require);
  const applyLegacy = plugin.apply;

  plugin.apply = function apply(ctx, config) {
    applyLegacy(ctx, config);
    try {
      // 样式与包裹层都由 effect 持有：关闭/热卸载时同时移除 DOM 与观察器。
      ctx.effect(() => plugin.__internal.installAttentionStyles(), 'dsh-inject-kit: sidebar attention styles');
      // ctx.effect 持有卸载器：关闭/重载插件时恢复原工作区组件，不留 portal。
      ctx.effect(() => installAttention(ctx), 'dsh-inject-kit: sidebar attention');
    } catch (error) {
      console.warn('[dsh-inject-kit] sidebar attention unavailable', error);
    }
  };

  plugin.__internal = {
    ...plugin.__internal,
    deriveAttention,
    ...layerInternal,
    ...prefInternal,
  };
  return plugin;
}
