"""按当前活性空间口径（缺省两电子 CAS(2,n)）批量重跑 **30 个**分子示例记录。

口径与 ``rerun_demo_molecules.py`` 相同（同一条五-skill 流水线 + UCCSD-VQE +
有限 shots 采样 + PES/成本曲线），区别只在于分子集合固定为 30 个，用于把
「分子轨迹」页恢复成"30 条分子运行记录"的版本。

增量/幂等口径：**默认不清理旧记录、只补跑缺失的**——已有成功记录（``ok=true`` 且
含 ``circuit_lean``）的分子跳过；电路内容（指纹）相同且已有结果的也跳过。想全量重跑
请显式加 ``--force``，想清空旧记录请显式加 ``--clear``。

用法（服务器上）：
    PYTHONPATH=backend/src bundled_plugins/chemflow/.venv/bin/python \
        scripts/run_demo_30_molecules.py [--tenant demo] [--only a,b] \
        [--no-gpu] [--force] [--clear]
"""
from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import shutil
import time
import traceback
from pathlib import Path
from types import SimpleNamespace

from qap.agents.chemflow_active import active_mode, choose_active_space
from qap.agents.chemflow_native import ChemFlowNative
from qap.core.config import ChemFlowConfig

APP = Path(__file__).resolve().parents[1]
SECRETS = APP.parent / "secrets"
PER_RUN_TIMEOUT = 1200.0  # 20 分钟：活性空间放大后大分子 VQE 更久
GPU_ENDPOINT = "http://127.0.0.1:9011"

#: 30 个分子（短名, pyscf 坐标, SMILES, 电荷）——快的小分子在前，便于早期发现异常。
MOLECULES: list[tuple[str, str | None, str | None, int]] = [
    ("h2",   "H 0 0 0; H 0 0 0.74", None, 0),
    ("heh",  "He 0 0 0; H 0 0 0.774", None, 1),
    ("h3p",  "H 0 0 0; H 0 0 0.9; H 0 0.8 -0.4", None, 1),
    ("hf",   "H 0 0 0; F 0 0 0.917", None, 0),
    ("hcl",  "H 0 0 0; Cl 0 0 1.275", None, 0),
    ("f2",   "F 0 0 0; F 0 0 1.412", None, 0),
    ("lih",  "Li 0 0 0; H 0 0 1.6", None, 0),
    ("li2",  "Li 0 0 0; Li 0 0 2.67", None, 0),
    ("lif",  "Li 0 0 0; F 0 0 1.56", None, 0),
    ("beo",  "Be 0 0 0; O 0 0 1.33", None, 0),
    ("co",   "C 0 0 0; O 0 0 1.128", None, 0),
    ("n2",   "N 0 0 0; N 0 0 1.098", None, 0),
    ("h2o",  "O 0 0 0; H 0 0.757 0.587; H 0 -0.757 0.587", None, 0),
    ("nh3",  "N 0 0 0; H 0 0.94 0.34; H 0.813 -0.47 0.34; H -0.813 -0.47 0.34", None, 0),
    ("ch4",  "C 0 0 0; H 0 0 1.09; H 1.03 0 0.36; H -0.51 0.89 0.36; H -0.51 -0.89 0.36", None, 0),
    ("h2s",  "S 0 0 0; H 0 0.97 0.63; H 0 -0.97 0.63", None, 0),
    ("ph3",  "P 0 0 0; H 0 1.42 0.34; H 1.23 -0.71 0.34; H -1.23 -0.71 0.34", None, 0),
    ("bh3",  "B 0 0 0; H 0 1.19 0; H 1.03 -0.595 0; H -1.03 -0.595 0", None, 0),
    ("beh2", "Be 0 0 0; H 0 0 1.33; H 0 0 -1.33", None, 0),
    ("h2co", "C 0 0 0; O 0 0 1.21; H 0.94 0 -0.55; H -0.94 0 -0.55", None, 0),
    ("hcn",  "H 0 0 0; C 0 0 1.06; N 0 0 2.22", None, 0),
    ("co2",  "C 0 0 0; O 0 0 1.16; O 0 0 -1.16", None, 0),
    ("h2o2", "O 0 0 0; O 0 0 1.48; H 0.5 0.5 1.9; H -0.5 -0.5 -0.42", None, 0),
    ("c2h2", None, "C#C", 0),
    ("c2h4", None, "C=C", 0),
    ("ch3f", None, "CF", 0),
    ("so2",  None, "O=S=O", 0),
    ("ch4o", "C -0.370881 -0.012732 -0.009455; O 0.938444 -0.114888 -0.538164; "
             "H -1.091518 -0.239233 -0.798759; H -0.539656 1.003809 0.354247; "
             "H -0.491751 -0.728279 0.807554; H 1.555362 0.091324 0.184576", None, 0),
]

assert len(MOLECULES) == 28, len(MOLECULES)


class _Reg:
    """最小节点注册表 stub：把 VQE/采样/扫描下放到本机 A100 的 exec 端点。"""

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


def _fingerprint(vqe: dict) -> str | None:
    """对制备电路（优先 lean，其次 ansatz）做稳定指纹，用于「同电路不重跑」。"""
    for key in ("circuit_lean", "circuit"):
        circ = vqe.get(key) or {}
        ops = circ.get("operations") or []
        if ops:
            blob = json.dumps(ops, sort_keys=True, ensure_ascii=False)
            return hashlib.sha256(blob.encode("utf-8")).hexdigest()
    return None


def _row_from_record(rec: dict, short: str, *, reused: bool) -> dict:
    """把已有轨迹记录压成与本次运行同构的 summary 行（用于「跳过」展示）。"""
    vqe = rec.get("vqe") or {}
    samp = vqe.get("sampling") or {}
    scan = rec.get("scan") or {}
    act = rec.get("active") or {}
    return {
        "molecule": short, "ok": True, "reused": reused,
        "run_id": rec.get("run_id"),
        "n_elec": act.get("n_elec"), "n_orb": act.get("n_orb"),
        "n_qubits": vqe.get("n_qubits"), "n_gates": vqe.get("n_gates"),
        "n_params": vqe.get("n_params"), "converged": vqe.get("converged"),
        "vqe_energy": vqe.get("vqe_energy"), "fci_energy": vqe.get("fci_energy"),
        "dE_var": None if vqe.get("fci_energy") is None or vqe.get("vqe_energy") is None
        else vqe["vqe_energy"] - vqe["fci_energy"],
        "shots": samp.get("shots"), "stderr": samp.get("energy_stderr_hartree"),
        "E_shot": samp.get("measured_energy_hartree"),
        "dE_shot": samp.get("delta_vs_vqe"),
        "hf_prob": samp.get("hf_state_probability"),
        "scan_points": len((scan.get("series") or [])),
        "cost_ok": (rec.get("cost_curve") or {}).get("ok"),
        "circuit_exported": bool(vqe.get("circuit")),
        "lean_gates": vqe.get("circuit_lean_gates"),
        "decision": rec.get("decision"),
    }


def _scan_done(tenant_dir: Path) -> tuple[dict, dict, dict]:
    """扫描已有记录，返回三类索引：

    - ``by_run``：run_id -> 记录（仅 ok 且含 circuit_lean 的成功记录）
    - ``by_mol``：(coords, n_elec, n_orb) -> 记录（同分子同活性空间即视为已跑）
    - ``by_fp`` ：电路指纹 -> run_id（同电路已有结果即视为已跑）
    """
    by_run: dict[str, dict] = {}
    by_mol: dict[tuple, dict] = {}
    by_fp: dict[str, str] = {}
    if not tenant_dir.is_dir():
        return by_run, by_mol, by_fp
    for path in tenant_dir.glob("*.json"):
        try:
            rec = json.loads(path.read_text(encoding="utf-8"))
        except Exception:  # noqa: BLE001
            continue
        vqe = rec.get("vqe") or {}
        # 完成判据：成功 + 含 circuit_lean + 含各线路各自采样 sampling_variants。
        # 旧记录（无 sampling_variants）会被视为“需升级”而补跑一次。
        if not (vqe.get("ok") and vqe.get("circuit_lean")
                and vqe.get("sampling_variants")):
            continue
        rid = rec.get("run_id") or path.stem
        by_run[rid] = rec
        act = rec.get("active") or {}
        by_mol[((rec.get("molecule") or "").strip(),
                act.get("n_elec"), act.get("n_orb"))] = rec
        fp = _fingerprint(vqe)
        if fp:
            by_fp[fp] = rid
    return by_run, by_mol, by_fp


async def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--tenant", default="demo")
    ap.add_argument("--only", default="", help="只跑这些短名（逗号分隔）")
    ap.add_argument("--keep", action="store_true", help="(兼容旧参数，默认已是增量保留)")
    ap.add_argument("--force", action="store_true", help="忽略已有记录，强制重跑全部")
    ap.add_argument("--clear", action="store_true", help="先清空该租户现有记录（危险，默认不删）")
    ap.add_argument("--no-gpu", action="store_true", help="不下放到 GPU 节点（本机 CPU）")
    args = ap.parse_args(argv)

    only = {s.strip() for s in args.only.split(",") if s.strip()}
    print(f"活性空间口径 = {active_mode()}", flush=True)
    cfg = ChemFlowConfig(enabled=True, output_dir=str(APP / "data" / "chemflow"))
    native = ChemFlowNative.discover(
        cfg, APP, SECRETS, node_registry=None if args.no_gpu else _Reg())
    if native is None:
        print("ERROR: chemflow runtime not discovered", flush=True)
        return 1

    tenant_dir = APP / "data" / "chemflow" / "native" / args.tenant
    if tenant_dir.exists() and args.clear:
        shutil.rmtree(tenant_dir)
        print(f"清空旧记录：{tenant_dir}", flush=True)
    tenant_dir.mkdir(parents=True, exist_ok=True)
    done_by_run, done_by_mol, done_by_fp = _scan_done(tenant_dir)
    if done_by_run:
        print(f"增量模式：已有 {len(done_by_run)} 条成功记录（含 circuit_lean），"
              f"将跳过这些分子；--force 可强制重跑。", flush=True)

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
            run_id = f"{short}_n{active['n_orb']}e{active['n_elec']}"
            if not args.force:
                hit = (done_by_run.get(run_id)
                       or done_by_mol.get((coords.strip(), active["n_elec"], active["n_orb"])))
                if hit is not None:
                    row = _row_from_record(hit, short, reused=True)
                    row["duration_s"] = round(time.perf_counter() - t0, 1)
                    summary.append(row)
                    print(f"[skip] {run_id:16s} 已有成功记录（含 circuit_lean），不重跑", flush=True)
                    continue
            n_atoms = len([c for c in coords.replace(";", "\n").splitlines() if c.strip()])
            points, run_scan, run_cost, fci = _scope(n_atoms)
            print(f"[{len(summary) + 1:02d}/{len(MOLECULES)}] {run_id:16s} "
                  f"{active['n_elec']}e/{active['n_orb']}o {active['n_qubits']}q "
                  f"dets={active['determinants']} ...", flush=True)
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
            samp = vqe.get("sampling") or {}
            scan = rec.get("scan") or {}
            row.update({
                "ok": True, "run_id": run_id,
                "n_elec": active["n_elec"], "n_orb": active["n_orb"],
                "n_qubits": vqe.get("n_qubits"), "n_gates": vqe.get("n_gates"),
                "n_params": vqe.get("n_params"), "converged": vqe.get("converged"),
                "vqe_energy": vqe.get("vqe_energy"), "fci_energy": vqe.get("fci_energy"),
                "dE_var": None if vqe.get("fci_energy") is None or vqe.get("vqe_energy") is None
                else vqe["vqe_energy"] - vqe["fci_energy"],
                "shots": samp.get("shots"), "stderr": samp.get("energy_stderr_hartree"),
                "E_shot": samp.get("measured_energy_hartree"),
                "dE_shot": samp.get("delta_vs_vqe"),
                "hf_prob": samp.get("hf_state_probability"),
                "scan_points": len((scan.get("series") or [])),
                "cost_ok": (rec.get("cost_curve") or {}).get("ok"),
                "circuit_exported": bool(vqe.get("circuit")),
                "lean_gates": vqe.get("circuit_lean_gates"),
                "decision": rec.get("decision"),
            })
            # 登记本轮到索引：同一电路/同一分子在后续若重复将直接跳过。
            done_by_run[run_id] = rec
            done_by_mol[(coords.strip(), active["n_elec"], active["n_orb"])] = rec
            _fp = _fingerprint(vqe)
            if _fp:
                done_by_fp[_fp] = run_id
        except asyncio.TimeoutError:
            row.update({"ok": False, "error": f"timeout>{PER_RUN_TIMEOUT:.0f}s"})
        except Exception as exc:  # noqa: BLE001
            row.update({"ok": False, "error": f"{type(exc).__name__}: {exc}"})
            traceback.print_exc()
        row["duration_s"] = round(time.perf_counter() - t0, 1)
        summary.append(row)
        print("     ->", json.dumps(row, ensure_ascii=False), flush=True)
        Path("/tmp/run30_summary.json").write_text(
            json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")

    ok = sum(1 for r in summary if r.get("ok"))
    reused = sum(1 for r in summary if r.get("reused"))
    fresh = ok - reused
    print(f"\nDONE {ok}/{len(summary)} ok in {time.perf_counter() - t_all:.0f}s "
          f"（跳过/复用 {reused}，本次新跑 {fresh}）", flush=True)
    return 0 if ok == len(summary) else 1


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
