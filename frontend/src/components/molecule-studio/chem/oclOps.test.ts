// @vitest-environment node
import '../test/setup';
import { describe, expect, it } from 'vitest';
import { SAMPLE_FILES } from '../samples';
import { buildMolecule } from './build';
import { getChemService } from './chemService';
import { distance } from './model';
import { parseStructureFile, writeMolfile } from './parsers';

const service = getChemService();

const fileMolfile = (fileName: string) => {
  const s = SAMPLE_FILES.find((f) => f.fileName === fileName)!;
  const mol = buildMolecule(parseStructureFile(fileName, s.content).structures[0], { sourceLabel: fileName });
  return writeMolfile(mol);
};

describe('OpenChemLib 运算', () => {
  it('从 2D 苯生成 3D：补氢、Kekulé 结构、C–C 键长合理', async () => {
    const board2D = (await service.to2D(fileMolfile('benzene.sdf'))).molfile;
    const res = await service.generate3D(board2D);
    expect(res).not.toBeNull();
    const mol = res!.molecule;
    expect(mol.atoms.filter((a) => a.element === 'H')).toHaveLength(6);
    expect(mol.bonds.filter((b) => b.order === 2)).toHaveLength(3);
    for (const b of mol.bonds) {
      if (mol.atoms[b.a].element === 'C' && mol.atoms[b.b].element === 'C') {
        const d = distance(mol.coords[b.a], mol.coords[b.b]);
        expect(d).toBeGreaterThan(1.35);
        expect(d).toBeLessThan(1.45);
      }
    }
  });

  it('空结构返回 null', async () => {
    const empty = '\n  Ketcher\n\n  0  0  0  0  0  0  0  0  0  0999 V2000\nM  END\n';
    expect(await service.generate3D(empty)).toBeNull();
  });

  it('3D 结构转 2D：隐去氢原子，输出 SVG', async () => {
    const res = await service.to2D(fileMolfile('water.xyz'));
    expect(res.svg).toContain('<svg');
    expect(res.molfile).toContain('V2000');
    expect(res.molfile).not.toMatch(/\sH\s+0\s+0/);
    expect(res.idcode.length).toBeGreaterThan(0);
  });

  it('同一结构的编码与坐标无关（用于判断画板是否被改动）', async () => {
    const fromFile = await service.to2D(fileMolfile('benzene.xyz'));
    const again = await service.idcode(fromFile.molfile);
    expect(again).toBe(fromFile.idcode);
  });
});
