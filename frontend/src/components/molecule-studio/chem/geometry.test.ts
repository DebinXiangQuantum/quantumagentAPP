// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { orientForDisplay } from './geometry';
import { distance, type Vec3 } from './model';

const signedVolume = (p: Vec3[]) => {
  const a = p[1].map((v, i) => v - p[0][i]);
  const b = p[2].map((v, i) => v - p[0][i]);
  const c = p[3].map((v, i) => v - p[0][i]);
  return a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
};

describe('orientForDisplay', () => {
  it('沿 z 轴的 N₂ 转到 x 轴方向，键长不变', () => {
    const out = orientForDisplay([
      [0, 0, 0],
      [0, 0, 1.098],
    ]);
    expect(Math.abs(out[0][0] - out[1][0])).toBeCloseTo(1.098, 6);
    expect(Math.abs(out[0][1]) + Math.abs(out[0][2])).toBeLessThan(1e-9);
    expect(distance(out[0], out[1])).toBeCloseTo(1.098, 9);
  });

  it('只旋转不镜像：手性中心的有向体积符号不变', () => {
    const pts: Vec3[] = [
      [0.1, 0.2, 0.3],
      [1.5, 0.1, -0.2],
      [-0.4, 1.3, 0.5],
      [0.2, -0.6, 1.4],
    ];
    const out = orientForDisplay(pts);
    expect(Math.sign(signedVolume(out))).toBe(Math.sign(signedVolume(pts)));
    expect(signedVolume(out)).toBeCloseTo(signedVolume(pts), 9);
  });

  it('平面分子转到 xy 平面（正对屏幕）', () => {
    // 水分子在 yz 平面
    const out = orientForDisplay([
      [0, 0, 0.1173],
      [0, 0.7572, -0.4692],
      [0, -0.7572, -0.4692],
    ]);
    for (const p of out) expect(Math.abs(p[2])).toBeLessThan(1e-9);
  });
});
