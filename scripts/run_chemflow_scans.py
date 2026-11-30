"""一次性脚本：为某租户的每个分子 × 每个 skill 生成带 PES 扫描曲线的运行轨迹。

在服务器上用 bundled ChemFlow venv 运行：
  PYTHONPATH=backend/src bundled_plugins/chemflow/.venv/bin/python scripts/run_chemflow_scans.py
"""
import asyncio
from pathlib import Path
from types import SimpleNamespace

from qap.core.config import ChemFlowConfig
from qap.agents.chemflow_skills import ChemFlowSkills

APP = Path("/home/zhengyusen/quantumagentAPP")
OUT = APP / "data/chemflow"
TENANT = "u-dd4badbd8d713d9c"
GPU_ENDPOINT = "http://127.0.0.1:9011"


class Reg:
    def code_capable_ids(self):
        return ("gpu-a100-0",)

    def find(self, n):
        return SimpleNamespace(kind="gpu", status="online")

    def exec_endpoint(self, n):
        return GPU_ENDPOINT


SKILLS = [
    "chemflow-modeling",
    "chemflow-rules",
    "chemflow-critic-and-report",
    "chemflow-design-loop",
    "chemflow-hybrid-candidates",
]

# (短名, 坐标, 电荷)
MOLECULES = [
    ("h2", "H 0 0 0; H 0 0 0.74", 0),
    ("lih", "Li 0 0 0; H 0 0 1.6", 0),
    ("h2o", "O 0 0 0; H 0 0.757 0.587; H 0 -0.757 0.587", 0),
    ("beh2", "Be 0 0 0; H 0 0 1.33; H 0 0 -1.33", 0),
    ("heh", "He 0 0 0; H 0 0 0.774", 1),
]

SHORT = {
    "chemflow-modeling": "modeling",
    "chemflow-rules": "rules",
    "chemflow-critic-and-report": "critic",
    "chemflow-design-loop": "design",
    "chemflow-hybrid-candidates": "hybrid",
}


async def main():
    cfg = ChemFlowConfig(enabled=True, output_dir=str(OUT))
    skills = ChemFlowSkills.discover(cfg, APP, node_registry=Reg())
    assert skills is not None, "chemflow runtime not discovered"
    tdir = OUT / "trajectories"
    if tdir.is_dir():
        for p in list(tdir.glob("*.json")) + list(tdir.glob("*.jsonl")):
            p.unlink()
    total = 0
    for mshort, mol, charge in MOLECULES:
        for skill in SKILLS:
            run_id = f"{mshort}-{SHORT[skill]}"
            summary = await skills.run(
                run_id=run_id, tenant_id=TENANT, skill_id=skill, molecule=mol,
                charge=charge, points=21, shots=1024, sampler="gpu",
            )
            ser = (summary.get("scan") or {}).get("series") or []
            ok = sum(1 for p in ser if p.get("hf") is not None)
            total += 1
            print(
                f"[{total}] {run_id:16s} {summary.get('formula'):6s} "
                f"status={summary.get('status')} pts={len(ser)}/{ok} "
                f"E={summary.get('measured_energy_hartree')} err={summary.get('error')}",
                flush=True,
            )
    print(f"ALL DONE: {total} runs", flush=True)


if __name__ == "__main__":
    asyncio.run(main())
