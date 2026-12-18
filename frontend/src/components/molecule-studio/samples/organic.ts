/** Eight self-contained CPU Qchemflow examples. Coordinates are offline OCL/MMFF94 candidates; energies are calculated only on execution. */
import sample0 from './files/qcl/organic/organic_acenes.py?raw';
import sample1 from './files/qcl/organic/organic_thiophene_oligomers.py?raw';
import sample2 from './files/qcl/organic/organic_bithiophene_scan.py?raw';
import sample3 from './files/qcl/organic/organic_biphenyl_scan.py?raw';
import sample4 from './files/qcl/organic/organic_aspirin_conformers.py?raw';
import sample5 from './files/qcl/organic/organic_ibuprofen_conformers.py?raw';
import sample6 from './files/qcl/organic/organic_polyethylene_segment.py?raw';
import sample7 from './files/qcl/organic/organic_polythiophene_segment.py?raw';

export const ORGANIC_SAMPLES: Array<{ label: string; fileName: string; content: string }> = [
  { label: '苯 / 萘 / 蒽：前线轨道与能隙', fileName: 'organic_acenes.py', content: sample0 },
  { label: '噻吩 n=1–4：前线轨道与能隙', fileName: 'organic_thiophene_oligomers.py', content: sample1 },
  { label: '2,2′-联噻吩：刚性二面角相对能量', fileName: 'organic_bithiophene_scan.py', content: sample2 },
  { label: '联苯：刚性二面角相对能量', fileName: 'organic_biphenyl_scan.py', content: sample3 },
  { label: '阿司匹林：候选构象相对能量', fileName: 'organic_aspirin_conformers.py', content: sample4 },
  {
    label: '布洛芬（固定单一对映体）：候选构象相对能量',
    fileName: 'organic_ibuprofen_conformers.py',
    content: sample5,
  },
  {
    label: '聚乙烯有限链段（正辛烷 C8H18）：候选构象相对能量',
    fileName: 'organic_polyethylene_segment.py',
    content: sample6,
  },
  {
    label: '聚噻吩有限链段（四聚体 C16H10S4）：候选构象相对能量',
    fileName: 'organic_polythiophene_segment.py',
    content: sample7,
  },
];
