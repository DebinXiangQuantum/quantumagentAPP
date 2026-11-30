"""按**真实价电子数**活性空间，批量重跑全部分子的五-skill 流水线。

与旧脚本 ``run_native_molecules.py`` 的区别：
  * 不再写死 ``2e/2~5o``；改用 ``qap.agents.chemflow_active.choose_active_space``
    —— n_elec = 分子真实价电子数，n_orb = 价层轨道数（受 12 比特预算约束）；
  * 只清理**指定租户**的旧记录（默认 demo），不碰其他用户目录；
  * 每个分子的活性空间口径写进 ``active_provenance``，前端可直接查看。

用法（在后端服务器上）：
    PYTHONPATH=backend/src bundled_plugins/chemflow/.venv/bin/python \
        scripts/rerun_valence_molecules.py --tenant demo [--only n2,h2o] [--keep]
"""
from __future__ import annotations

import argparse
import asyncio
import json
import shutil
import time
import traceback
from pathlib import Path
from types import SimpleNamespace

from qap.agents.chemflow_active import choose_active_space
from qap.agents.chemflow_native import ChemFlowNative
from qap.core.config import ChemFlowConfig

APP = Path(__file__).resolve().parents[1]
SECRETS = APP.parent / "secrets"
PER_RUN_TIMEOUT = 300.0  # 单分子硬超时：5 分钟
GPU_ENDPOINT = "http://127.0.0.1:9011"

# 分子目录：(短名, pyscf 坐标 或 None, SMILES 或 None, 电荷)
MOLECULES: list[tuple[str, str | None, str | None, int]] = [
    ("h2",   "H 0 0 0; H 0 0 0.74", None, 0),
    ("heh",  "He 0 0 0; H 0 0 0.774", None, 1),
    ("h3p",  "H 0 0 0; H 0 0 0.9; H 0 0.8 -0.4", None, 1),
    ("lih",  "Li 0 0 0; H 0 0 1.6", None, 0),
    ("li2",  "Li 0 0 0; Li 0 0 2.67", None, 0),
    ("lif",  "Li 0 0 0; F 0 0 1.56", None, 0),
    ("beo",  "Be 0 0 0; O 0 0 1.33", None, 0),
    ("beh2", "Be 0 0 0; H 0 0 1.33; H 0 0 -1.33", None, 0),
    ("bh3",  "B 0 0 0; H 0 1.19 0; H 1.03 -0.595 0; H -1.03 -0.595 0", None, 0),
    ("ch4",  "C 0 0 0; H 0 0 1.09; H 1.03 0 0.36; H -0.51 0.89 0.36; H -0.51 -0.89 0.36", None, 0),
    ("nh3",  "N 0 0 0; H 0 0.94 0.34; H 0.813 -0.47 0.34; H -0.813 -0.47 0.34", None, 0),
    ("h2o",  "O 0 0 0; H 0 0.757 0.587; H 0 -0.757 0.587", None, 0),
    ("h2o2", "O 0 0 0; O 0 0 1.48; H 0.5 0.5 1.9; H -0.5 -0.5 -0.42", None, 0),
    ("h2co", "C 0 0 0; O 0 0 1.21; H 0.94 0 -0.55; H -0.94 0 -0.55", None, 0),
    ("hf",   "H 0 0 0; F 0 0 0.917", None, 0),
    ("hcl",  "H 0 0 0; Cl 0 0 1.275", None, 0),
    ("h2s",  "S 0 0 0; H 0 0.97 0.63; H 0 -0.97 0.63", None, 0),
    ("ph3",  "P 0 0 0; H 0 1.42 0.34; H 1.23 -0.71 0.34; H -1.23 -0.71 0.34", None, 0),
    ("f2",   "F 0 0 0; F 0 0 1.412", None, 0),
    ("n2",   "N 0 0 0; N 0 0 1.098", None, 0),
    ("co",   "C 0 0 0; O 0 0 1.128", None, 0),
    ("co2",  "C 0 0 0; O 0 0 1.16; O 0 0 -1.16", None, 0),
    ("hcn",  "H 0 0 0; C 0 0 1.06; N 0 0 2.22", None, 0),
    ("c2h4", None, "C=C", 0),
    ("c2h2", None, "C#C", 0),
    ("ch3f", None, "CF", 0),
    ("so2",  None, "O=S=O", 0),
    ("ch4o", "C -0.370881 -0.012732 -0.009455; O 0.938444 -0.114888 -0.538164; "
             "H -1.091518 -0.239233 -0.798759; H -0.539656 1.003809 0.354247; "
             "H -0.491751 -0.728279 0.807554; H 1.555362 0.091324 0.184576", None, 0),
    ("c6h6", "C -0.301817 -1.361726 -0.012130; C -1.329986 -0.419775 0.021584; "
             "C -1.028169 0.941951 0.033713; C 0.301817 1.361726 0.012122; "
             "C 1.329986 0.419775 -0.021589; C 1.028169 -0.941951 -0.033714; "
             "H -0.536967 -2.422668 -0.021574; H -2.366198 -0.746828 0.038404; "
             "H -1.829232 1.675838 0.059986; H 0.536969 2.422667 0.021570; "
             "H 2.366197 0.746832 -0.038398; H 1.829231 -1.675840 -0.059974", None, 0),
    ("c6h12", "C 1.000563 0.958821 0.506267; C -0.166994 1.420596 -0.361649; "
              "C -1.372135 0.494247 -0.223017; C -1.000563 -0.958821 -0.506268; "
              "C 0.166993 -1.420596 0.361650; C 1.372134 -0.494247 0.223017; "
              "H 0.732736 1.066684 1.564586; H 1.869193 1.602977 0.329289; "
              "H 0.149575 1.451862 -1.411513; H -0.452360 2.441362 -0.083480; "
              "H -1.778700 0.574947 0.792659; H -2.163726 0.813334 -0.910288; "
              "H -0.732733 -1.066685 -1.564586; H -1.869191 -1.602979 -0.329292; "
              "H -0.149575 -1.451863 1.411513; H 0.452357 -2.441362 0.083478; "
              "H 1.778701 -0.574947 -0.792658; H 2.163725 -0.813331 0.910291", None, 0),
    ("c5h5n", "C -0.350720 1.129497 -0.052957; C 1.003992 0.814389 -0.037507; "
              "C 1.365583 -0.521946 0.025119; N 0.477934 -1.539190 0.072166; "
              "C -0.830181 -1.202318 0.055724; C -1.289116 0.103854 -0.005545; "
              "H -0.672482 2.165731 -0.101541; H 1.760058 1.590354 -0.073353; "
              "H 2.410256 -0.818866 0.039553; H -1.523265 -2.037694 0.094378; "
              "H -2.352059 0.316187 -0.016035", None, 0),
]


class _Reg:
    """最小的节点注册表 stub：把 VQE/扫描下放到本机 A100 节点的 exec 端点。"""

    def code_capable_ids(self):
        return ("gpu-a100-0",)

    def find(self, _n):
        return SimpleNamespace(kind="gpu", status="online")

    def exec_endpoint(self, _n):
        return GPU_ENDPOINT


def _scope(n_atoms: int) -> tuple[int, bool, bool, bool]:
    if n_atoms <= 4:
        return 7, True, True, True
    if n_atoms <= 6:
        return 5, True, True, False
    if n_atoms <= 10:
        return 3, True, False, False
    return 0, False, False, False


async def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--tenant", default="demo")
    ap.add_argument("--only", default="", help="只跑这些短名（逗号分隔）")
    ap.add_argument("--keep", action="store_true", help="保留该租户已有记录（不清理）")
    ap.add_argument("--no-gpu", action="store_true", help="不下放到 GPU 节点（本机 CPU）")
    args = ap.parse_args(argv)

    only = {s.strip() for s in args.only.split(",") if s.strip()}
    cfg = ChemFlowConfig(enabled=True, output_dir=str(APP / "data" / "chemflow"))
    native = ChemFlowNative.discover(
        cfg, APP, SECRETS, node_registry=None if args.no_gpu else _Reg())
    if native is None:
        print("ERROR: chemflow runtime not discovered", flush=True)
        return 1

    tenant_dir = APP / "data" / "chemflow" / "native" / args.tenant
    if tenant_dir.exists() and not args.keep:
        shutil.rmtree(tenant_dir)
        print(f"清空旧记录：{tenant_dir}", flush=True)
    tenant_dir.mkdir(parents=True, exist_ok=True)

    summary: list[dict] = []
    t_all = time.perf_counter()
    for short, coords, smiles, charge in MOLECULES:
        if only and short not in only:
            continue
        t0 = time.perf_counter()
        row: dict = {"molecule": short}
        try:
            if coords is None:
                geo = await native.geometry(name=None, smiles=smiles, charge=charge)
                if not geo.get("ok"):
                    raise RuntimeError(f"geometry failed: {geo.get('error')}")
                coords = str(geo.get("atoms") or "").strip()
            active = choose_active_space(coords, charge, basis="sto-3g")
            run_id = f"{short}_q{charge}_n{active['n_orb']}e{active['n_elec']}" if charge \
                else f"{short}_n{active['n_orb']}e{active['n_elec']}"
            n_atoms = len([c for c in coords.replace(";", "\n").splitlines() if c.strip()])
            points, run_scan, run_cost, fci = _scope(n_atoms)
            print(f"[{len(summary) + 1}] {run_id:22s} {active['n_elec']}e/{active['n_orb']}o "
                  f"{active['n_qubits']}q dets={active['determinants']} ...", flush=True)
            rec = await asyncio.wait_for(
                native.run_molecule(
                    tenant_id=args.tenant, run_id=run_id, molecule=coords, charge=charge,
                    basis="sto-3g", active_elec=active["n_elec"], active_orb=active["n_orb"],
                    active_provenance=active["provenance"],
                    scan_points=points, run_scan=run_scan, run_cost_scan=run_cost,
                    scan_compute_fci=fci,
                ),
                timeout=PER_RUN_TIMEOUT,
            )
            vqe = rec.get("vqe") or {}
            row.update({
                "ok": True, "run_id": run_id,
                "n_elec": active["n_elec"], "n_orb": active["n_orb"],
                "n_qubits": vqe.get("n_qubits"), "n_determinants": vqe.get("n_determinants"),
                "n_params": vqe.get("n_params"), "n_gates": vqe.get("n_gates"),
                "circuit": bool(vqe.get("circuit")),
                "vqe_energy": vqe.get("vqe_energy"), "fci_energy": vqe.get("fci_energy"),
                "converged": vqe.get("converged"),
                "sampling_ok": (vqe.get("sampling") or {}).get("ok"),
                "decision": rec.get("decision"),
            })
        except asyncio.TimeoutError:
            row.update({"ok": False, "error": f"timeout>{PER_RUN_TIMEOUT:.0f}s"})
        except Exception as exc:  # noqa: BLE001
            row.update({"ok": False, "error": f"{type(exc).__name__}: {exc}"})
            traceback.print_exc()
        row["duration_s"] = round(time.perf_counter() - t0, 1)
        summary.append(row)
        print("     ->", json.dumps(row, ensure_ascii=False), flush=True)
        Path("/tmp/rerun_valence_summary.json").write_text(
            json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")

    ok = sum(1 for r in summary if r.get("ok"))
    print(f"\nDONE {ok}/{len(summary)} ok in {time.perf_counter() - t_all:.0f}s", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
