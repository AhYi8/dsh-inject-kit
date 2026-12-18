// 「需要关注」区的本机 UI 偏好。只存开关与折叠，不存会话、未读或凭据。
export const ATTENTION_ENABLED_KEY = 'dsh-inject-kit.attention.enabled.v1';
export const ATTENTION_COLLAPSED_KEY = 'dsh-inject-kit.attention.collapsed.v1';

function parseBoolean(raw, fallback) {
  if (raw === 'true' || raw === '1') return true;
  if (raw === 'false' || raw === '0') return false;
  return fallback;
}

/**
 * 偏好仓库工厂：注入 storage 便于测试，也可探测 localStorage 不可用。
 */
export function createAttentionPreferences(getStorage) {
  const listeners = new Set();
  // 写入失败或没有 localStorage 时仍保留本页面会话内的有效偏好，
  // 不能让设置开关看起来可点、实际却因每次读回默认值而无效。
  const volatile = new Map();
  function read(key, fallback) {
    if (volatile.has(key)) return volatile.get(key) === '1';
    try {
      return parseBoolean(getStorage()?.getItem(key), fallback);
    } catch {
      return fallback;
    }
  }
  function write(key, value) {
    const enabled = value === true;
    try {
      // 同一浏览器内开关立即生效；无存储时本次页面仍能切换，只是不持久化。
      const storage = getStorage();
      if (!storage) throw new Error('localStorage unavailable');
      storage.setItem(key, enabled ? '1' : '0');
      volatile.delete(key);
    } catch { /* 隐私模式或配额异常：本次页面改用内存态 */ volatile.set(key, enabled ? '1' : '0'); }
    for (const listener of [...listeners]) {
      try { listener(); } catch { /* 单个订阅者异常不阻断其余订阅 */ }
    }
  }
  return {
    enabled: () => read(ATTENTION_ENABLED_KEY, true),
    collapsed: () => read(ATTENTION_COLLAPSED_KEY, false),
    setEnabled: (value) => write(ATTENTION_ENABLED_KEY, value === true),
    setCollapsed: (value) => write(ATTENTION_COLLAPSED_KEY, value === true),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

function browserStorage() {
  try {
    return typeof globalThis.localStorage === 'undefined' ? null : globalThis.localStorage;
  } catch {
    return null;
  }
}

export const attentionPreferences = createAttentionPreferences(browserStorage);

export const attentionInternal = { ATTENTION_ENABLED_KEY, ATTENTION_COLLAPSED_KEY, createAttentionPreferences };
