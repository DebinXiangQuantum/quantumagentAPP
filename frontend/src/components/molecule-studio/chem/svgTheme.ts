import type { ThemeName } from '../styles/tokens';

/**
 * OpenChemLib 的 2D SVG 默认按白底配色：键线纯黑，Cl、S 等亮色在浅底上看不清，
 * N、O 等深色在深底上看不清。这里把黑色换成 currentColor（跟随主题文字色），
 * 并按主题替换对比度不足的元素颜色。
 */
const DARK_THEME_COLORS: Record<string, string> = {
  'rgb(48,80,248)': 'rgb(122,150,255)', // N
  'rgb(255,13,13)': 'rgb(255,110,110)', // O
  'rgb(160,0,0)': 'rgb(240,120,120)', // O（键线）
  'rgb(166,41,41)': 'rgb(226,128,128)', // Br
  'rgb(148,0,148)': 'rgb(214,128,214)', // I
};

const LIGHT_THEME_COLORS: Record<string, string> = {
  'rgb(31,240,31)': 'rgb(24,140,24)', // Cl
  'rgb(205,205,38)': 'rgb(150,136,0)', // S
  'rgb(144,224,80)': 'rgb(70,150,40)', // F
};

export function themeSvg(svg: string, theme: ThemeName): string {
  let out = svg.replace(/rgb\(0,0,0\)/g, 'currentColor');
  const map = theme === 'dark' ? DARK_THEME_COLORS : LIGHT_THEME_COLORS;
  for (const [from, to] of Object.entries(map)) out = out.split(from).join(to);
  // 去掉固定宽高，由容器决定尺寸（保留 viewBox）
  out = out.replace(/(<svg\b[^>]*?)\s+width="[^"]*"\s+height="[^"]*"/, '$1');
  return out;
}
