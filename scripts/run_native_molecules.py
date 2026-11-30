"""用 ChemFlow 原生子 Agent 流水线（五 skill）为一批分子各跑一次真实模拟，
并把 UCCSD-VQE 线路 + 收敛历史 + 势能面扫描（PES）+ 成本标度曲线写入
``data/chemflow/native/<tenant>``（前端「分子轨迹」读取的目录）。

本轮诉求：**尽可能增大活性空间 n_orb**（2 电子活性空间，闭壳单重态，sto-3g），
让不同分子的 UCCSD 变分线路真正拉开差异（不再只差一个 Ry 角）。
n_orb 上界 = min(分子在当前基组下可用的最大活性轨道数, CAP)；CAP=4 是因为
n_orb>=5 时 VQE/采样在本机耗时超过 10 分钟，不适合批量演示。

真实计算、真实门电路、真实有限 shots 采样（无 GPU 节点时回落本地 CPU），
超时/失败如实记录并跳过，绝不伪造。
"""
from __future__ import annotations

import asyncio
import json
import shutil
import sys
import time
import traceback
from pathlib import Path

from qap.core.config import ChemFlowConfig
from qap.agents.chemflow_native import ChemFlowNative

APP = Path(__file__).resolve().parents[1]
SECRETS = APP.parent / "secrets"
TENANT = "demo"
PER_RUN_TIMEOUT = 300.0
CAP_NORB = 4  # n_orb>=5 VQE 太慢，批量演示封顶

# (run 前缀, pyscf 坐标, 电荷, 该分子 2e 活性空间下最大可用 n_orb)
MOLECULES: list[tuple[str, str, int, int]] = [
    ("h2",   "H 0 0 0; H 0 0 0.74", 0, 2),
    ("heh",  "He 0 0 0; H 0 0 0.774", 1, 2),
    ("h3p",  "H 0 0 0; H 0 0 0.9; H 0 0.8 -0.4", 1, 3),
    ("lih",  "Li 0 0 0; H 0 0 1.6", 0, 5),
    ("lif",  "Li 0 0 0; F 0 0 1.56", 0, 5),
    ("beo",  "Be 0 0 0; O 0 0 1.33", 0, 5),
    ("beh2", "Be 0 0 0; H 0 0 1.33; H 0 0 -1.33", 0, 5),
    ("bh3",  "B 0 0 0; H 0 1.19 0; H 1.03 -0.595 0; H -1.03 -0.595 0", 0, 5),
    ("ch4",  "C 0 0 0; H 0 0 1.09; H 1.03 0 0.36; H -0.51 0.89 0.36; H -0.51 -0.89 0.36", 0, 5),
    ("nh3",  "N 0 0 0; H 0 0.94 0.34; H 0.813 -0.47 0.34; H -0.813 -0.47 0.34", 0, 4),
    ("h2o",  "O 0 0 0; H 0 0.757 0.587; H 0 -0.757 0.587", 0, 3),
    ("h2o2", "O 0 0 0; O 0 0 1.48; H 0.5 0.5 1.9; H -0.5 -0.5 -0.42", 0, 4),
    ("h2co", "C 0 0 0; O 0 0 1.21; H 0.94 0 -0.55; H -0.94 0 -0.55", 0, 5),
    ("hf",   "H 0 0 0; F 0 0 0.917", 0, 2),
    ("hcl",  "H 0 0 0; Cl 0 0 1.275", 0, 2),
    ("h2s",  "S 0 0 0; H 0 0.97 0.63; H 0 -0.97 0.63", 0, 3),
    ("ph3",  "P 0 0 0; H 0 1.42 0.34; H 1.23 -0.71 0.34; H -1.23 -0.71 0.34", 0, 4),
    ("f2",   "F 0 0 0; F 0 0 1.412", 0, 2),
    ("li2",  "Li 0 0 0; Li 0 0 2.67", 0, 8),
    ("n2",   "N 0 0 0; N 0 0 1.098", 0, 4),
    ("co",   "C 0 0 0; O 0 0 1.128", 0, 4),
    ("hcn",  "H 0 0 0; C 0 0 1.06; N 0 0 2.22", 0, 5),
    ("co2",  "C 0 0 0; O 0 0 1.16; O 0 0 -1.16", 0, 5),
]


def sizes_for(max_orb: int) -> list[int]:
    return [max(2, min(max_orb, CAP_NORB))]


async def main() -> int:
    cfg = ChemFlowConfig(enabled=True, output_dir=str(APP / "data" / "chemflow"))
    native = ChemFlowNative.discover(cfg, APP, SECRETS, node_registry=None)
    if native is None:
        print("ERROR: chemflow runtime not discovered", file=sys.stderr)
        return 1

    summary: list[dict] = []
    t_all = time.perf_counter()
    for name, mol, charge, max_orb in MOLECULES:
        for n_orb in sizes_for(max_orb):
            run_id = f"{name}_n{n_orb}"
            t0 = time.perf_counter()
            print(f"[{len(summary)+1}] {run_id:10s} charge={charge:+d} 2e/{n_orb}o ...", flush=True)
            try:
                rec = await asyncio.wait_for(
                    native.run_molecule(
                        tenant_id=TENANT, run_id=run_id, molecule=mol, charge=charge,
                        basis="sto-3g", active_elec=2, active_orb=n_orb,
                    ),
                    timeout=PER_RUN_TIMEOUT,
                )
                vqe = rec.get("vqe") or {}
                scan = rec.get("scan") or {}
                cc = rec.get("cost_curve") or {}
                samp = vqe.get("sampling") or {}
                row = {
                    "run_id": run_id, "ok": True,
                    "decision": rec.get("decision"),
                    "vqe_converged": vqe.get("converged"),
                    "n_qubits": vqe.get("n_qubits"),
                    "n_gates": vqe.get("n_gates"),
                    "n_params": vqe.get("n_params"),
                    "sampling_ok": samp.get("ok"),
                    "sampling_terms": samp.get("n_terms"),
                    "scan_points": len(scan.get("series") or []),
                    "cost_fit": bool(cc.get("fit")),
                    "duration_s": round(time.perf_counter() - t0, 1),
                }
            except asyncio.TimeoutError:
                row = {"run_id": run_id, "ok": False, "error": f"timeout>{PER_RUN_TIMEOUT:.0f}s",
                       "duration_s": round(time.perf_counter() - t0, 1)}
            except Exception as exc:  # noqa: BLE001
                row = {"run_id": run_id, "ok": False,
                       "error": f"{type(exc).__name__}: {exc}",
                       "duration_s": round(time.perf_counter() - t0, 1)}
                traceback.print_exc()
            summary.append(row)
            print("     ->", row, flush=True)
            Path("/tmp/run_all_summary.json").write_text(
                json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")

    ok = sum(1 for r in summary if r.get("ok"))
    print(f"\nDONE {ok}/{len(summary)} runs ok in {time.perf_counter()-t_all:.0f}s", flush=True)
    return 0


if __name__ == "__main__":
    native_dir = APP / "data" / "chemflow" / "native"
    if native_dir.exists():
        shutil.rmtree(native_dir)
        print(f"removed old native data: {native_dir}", flush=True)
    raise SystemExit(asyncio.run(main()))
