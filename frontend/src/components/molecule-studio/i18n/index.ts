/**
 * 轻量 i18n：文案集中在字典里，组件只调用 t(key, params)。
 * 第一阶段只有中文；以后加英文 / 日文时新增字典并切换 current 即可，不用改组件。
 */
import { zh, type MessageKey } from './zh';

export type { MessageKey };
export type Language = 'zh';

const dictionaries: Record<Language, Record<MessageKey, string>> = { zh };
let current: Language = 'zh';

export function setLanguage(lang: Language): void {
  current = lang;
}

export function t(key: MessageKey, params?: Record<string, string | number>): string {
  const template = dictionaries[current][key] ?? key;
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (m, name: string) =>
    name in params ? String(params[name]) : m,
  );
}
