/** WebGL 需要具体颜色值，从平台挂在文档上的当前主题读取。 */
export type { ThemeId as ThemeName } from '../../../styles/tokens';

export function readToken(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(`--${name}`).trim();
}
