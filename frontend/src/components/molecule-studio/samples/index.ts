/** 示例数据：随源码提供，供演示、验收与自动化测试使用（文件位于同目录 files/）。 */
import benzeneMol2 from './files/benzene.mol2?raw';
import benzenePdb from './files/benzene.pdb?raw';
import benzeneSdf from './files/benzene.sdf?raw';
import benzeneXyz from './files/benzene.xyz?raw';
import n2ScanXyz from './files/n2_scan.xyz?raw';
import n2Xyz from './files/n2.xyz?raw';
import qclN2Curve from './files/qcl/n2_curve.py?raw';
import qclN2Point from './files/qcl/n2_point.py?raw';
import qclReaction from './files/qcl/reaction_energy.py?raw';
import qclWater from './files/qcl/water_zmatrix.py?raw';
import { ORGANIC_SAMPLES } from './organic';
import waterMol2 from './files/water.mol2?raw';
import waterPdb from './files/water.pdb?raw';
import waterSdf from './files/water.sdf?raw';
import waterXyz from './files/water.xyz?raw';

export interface SampleFile {
  fileName: string;
  label: string;
  content: string;
}

export const SAMPLE_FILES: SampleFile[] = [
  { fileName: 'n2.xyz', label: 'N₂（.xyz）', content: n2Xyz },
  { fileName: 'n2_scan.xyz', label: 'N₂ 键长扫描，5 帧（.xyz）', content: n2ScanXyz },
  { fileName: 'water.xyz', label: '水（.xyz）', content: waterXyz },
  { fileName: 'water.pdb', label: '水（.pdb）', content: waterPdb },
  { fileName: 'water.mol2', label: '水（.mol2）', content: waterMol2 },
  { fileName: 'water.sdf', label: '水（.sdf）', content: waterSdf },
  { fileName: 'benzene.xyz', label: '苯（.xyz）', content: benzeneXyz },
  { fileName: 'benzene.pdb', label: '苯（.pdb）', content: benzenePdb },
  { fileName: 'benzene.mol2', label: '苯（.mol2）', content: benzeneMol2 },
  { fileName: 'benzene.sdf', label: '苯（.sdf）', content: benzeneSdf },
];

/** QCL 示例程序：写法与 Qchemflow 仓库 qcl/apps/ 中的程序一致。 */
export const QCL_SAMPLES: SampleFile[] = [
  ...ORGANIC_SAMPLES,
  { fileName: 'n2_point.py', label: 'N₂ · 单点能量', content: qclN2Point },
  { fileName: 'n2_curve.py', label: 'N₂ · 键长扫描与能量曲线', content: qclN2Curve },
  { fileName: 'reaction_energy.py', label: 'H₂ → 2 H 反应能（两个分子，含开壳层）', content: qclReaction },
  { fileName: 'water_zmatrix.py', label: '水（Z-matrix，bohr 单位）', content: qclWater },
];

/** 上游 QCL 介绍截图中的示例程序（N₂ 解离曲线中的一个键长）。 */
export const QCL_SAMPLE_PROGRAM = qclN2Point;
