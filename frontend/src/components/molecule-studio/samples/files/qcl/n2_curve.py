"""N₂ 键长扫描。RHF/cc-pVDZ 教学近似，长键区不宜作为精确解离能。"""
import json
import qcl

DISTANCES = (0.9, 1.0, 1.098, 1.2, 1.4, 1.6, 1.9, 2.2)


@qcl.workflow
def n2_curve(distances, cpu):
    curve = []
    for distance in distances:
        molecule = qcl.Molecule(f"N 0 0 0; N 0 0 {distance}", "cc-pvdz")
        curve.append(qcl.scf.rhf(molecule).to(cpu).energy)
    return curve


if __name__ == "__main__":
    cpu = qcl.Cluster.local().cpus[0]
    plan = n2_curve.compile(DISTANCES, cpu)
    energies = plan.run()
    points = []
    for d, energy in zip(DISTANCES, energies, strict=True):
        print(f"d={d} Å, E={energy.value:.9f} Ha")
        # 二维沿用源码第一个分子定义的成键关系；三维展示实际扫描坐标。
        points.append({"x": d, "y": float(energy.value), "moleculeIndex": 0,
                       "xyz": f"2\nN2 {d} angstrom\nN 0 0 0\nN 0 0 {d}\n"})
    print("QAP_SERIES " + json.dumps({
        "title": "N₂ 键长扫描 · RHF/cc-pVDZ", "xLabel": "键长 (Å)",
        "yLabel": "能量 (Ha)", "points": points
    }, ensure_ascii=False, allow_nan=False))

    # 图表和图片可同时输出。没有 Matplotlib 时仍保留可交互的数值。
    try:
        import matplotlib.pyplot as plt
    except ImportError:
        print("未安装 Matplotlib，保留交互曲线。")
    else:
        plt.plot(DISTANCES, [p["y"] for p in points], "o-")
        plt.xlabel("N-N distance (Å)")
        plt.ylabel("RHF energy (Ha)")
        plt.tight_layout()
        plt.show()
