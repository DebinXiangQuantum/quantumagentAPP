import type { Vec3 } from './model';

/** 对称 3×3 矩阵的 Jacobi 特征分解；vectors 的第 i 列是第 i 个特征向量。 */
export function jacobiEigen3(m: readonly (readonly number[])[]): { values: number[]; vectors: number[][] } {
  const a = m.map((r) => r.slice());
  const v = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  const pairs: Array<[number, number]> = [
    [0, 1],
    [0, 2],
    [1, 2],
  ];
  for (let sweep = 0; sweep < 50; sweep++) {
    const off = a[0][1] ** 2 + a[0][2] ** 2 + a[1][2] ** 2;
    if (off < 1e-20) break;
    for (const [p, q] of pairs) {
      if (Math.abs(a[p][q]) < 1e-15) continue;
      const theta = (a[q][q] - a[p][p]) / (2 * a[p][q]);
      const t = (theta >= 0 ? 1 : -1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
      const c = 1 / Math.sqrt(t * t + 1);
      const s = t * c;
      for (let k = 0; k < 3; k++) {
        const akp = a[k][p];
        const akq = a[k][q];
        a[k][p] = c * akp - s * akq;
        a[k][q] = s * akp + c * akq;
      }
      for (let k = 0; k < 3; k++) {
        const apk = a[p][k];
        const aqk = a[q][k];
        a[p][k] = c * apk - s * aqk;
        a[q][k] = s * apk + c * aqk;
      }
      for (let k = 0; k < 3; k++) {
        const vkp = v[k][p];
        const vkq = v[k][q];
        v[k][p] = c * vkp - s * vkq;
        v[k][q] = s * vkp + c * vkq;
      }
    }
  }
  return { values: [a[0][0], a[1][1], a[2][2]], vectors: v };
}

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

/**
 * 仅用于 3D 显示：把分子平移到质心并转到主轴方向（最长方向朝 x，其次朝 y），
 * 线形分子横向展开、平面分子正对屏幕。只做旋转（行列式为 +1），不会变成镜像，手性不变。
 */
export function orientForDisplay(coords: readonly Vec3[]): Vec3[] {
  const n = coords.length;
  if (n === 0) return [];
  const center: Vec3 = [0, 0, 0];
  for (const p of coords) {
    center[0] += p[0] / n;
    center[1] += p[1] / n;
    center[2] += p[2] / n;
  }
  const d = coords.map((p) => [p[0] - center[0], p[1] - center[1], p[2] - center[2]] as Vec3);
  if (n < 2) return d;
  const cov = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  for (const p of d) {
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) cov[i][j] += p[i] * p[j];
  }
  const { values, vectors } = jacobiEigen3(cov);
  const order = [0, 1, 2].sort((x, y) => values[y] - values[x]);
  const axis = (i: number): Vec3 => [vectors[0][i], vectors[1][i], vectors[2][i]];
  const e1 = axis(order[0]);
  const e2 = axis(order[1]);
  let e3 = axis(order[2]);
  if (dot(cross(e1, e2), e3) < 0) e3 = [-e3[0], -e3[1], -e3[2]];
  return d.map((p) => [dot(p, e1), dot(p, e2), dot(p, e3)]);
}
