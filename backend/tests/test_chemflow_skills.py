"""ChemFlow skills 执行器与轨迹存储测试（不触网、不消耗真机）。"""

from __future__ import annotations

import asyncio
import json
import subprocess
from pathlib import Path
from types import SimpleNamespace

import pytest

from qap.agents.chemflow_skills import ChemFlowSkills, list_skills
from qap.core.config import ChemFlowConfig

BASE_DIR = Path(__file__).resolve().parents[2]
SKILLS_DIR = BASE_DIR / "bundled_plugins/chemflow/runtime/plugin/skills"
BUNDLED_PY = BASE_DIR / "bundled_plugins/chemflow/.venv/bin/python"

requires_runtime = pytest.mark.skipif(
    not (BUNDLED_PY.is_file() and SKILLS_DIR.is_dir()),
    reason="bundled ChemFlow runtime not bootstrapped",
)


class _FakeNode:
    kind = "gpu"
    status = "online"


class _FakeRegistry:
    def __init__(self, node_ids=("gpu-a100-0",)):
        self._ids = tuple(node_ids)

    def code_capable_ids(self):
        return self._ids

    def find(self, node_id):
        return _FakeNode() if node_id in self._ids else None

    def exec_endpoint(self, node_id):
        return "http://127.0.0.1:9011" if node_id in self._ids else None


class _LocalWorker:
    """在本机用 bundled python 执行节点脚本（模拟 GPU 节点 worker）。"""

    def __init__(self, url):
        self.url = url

    async def execute(self, code, timeout_s=120, packages=None):
        import tempfile

        with tempfile.TemporaryDirectory() as tmp:
            script = Path(tmp) / "task.py"
            script.write_text(code, encoding="utf-8")
            proc = subprocess.run(
                [str(BUNDLED_PY), str(script)],
                capture_output=True, text=True, timeout=timeout_s,
            )
            return {
                "exit_code": proc.returncode, "stdout": proc.stdout,
                "stderr": proc.stderr, "duration_ms": 1.0,
                "peak_rss_mb": 1.0, "timed_out": False,
            }

    async def aclose(self):
        return None


def _runner(tmp_path, registry=None, worker=None):
    cfg = ChemFlowConfig(enabled=True, output_dir=str(tmp_path))
    return ChemFlowSkills.discover(
        cfg, BASE_DIR,
        node_registry=registry or _FakeRegistry(),
        worker_client_factory=worker or _LocalWorker,
    )


_ALL_SKILLS = [
    "chemflow-rules",
    "chemflow-modeling",
    "chemflow-design-loop",
    "chemflow-hybrid-candidates",
    "chemflow-critic-and-report",
]


def test_list_skills_parses_bundled_catalog():
    skills = list_skills(SKILLS_DIR)
    ids = {s["id"] for s in skills}
    # 五条 skill 契约必须齐全，否则 plugin build / 角色隔离会缺件。
    assert set(_ALL_SKILLS) <= ids
    assert all(s["description"] for s in skills)


@requires_runtime
@pytest.mark.parametrize("skill_id", _ALL_SKILLS)
def test_every_skill_runs_end_to_end(tmp_path, skill_id):
    """每个 skill 都能被 catalog 接受并跑通 select_skill→…→report 全链路。"""
    runner = _runner(tmp_path)
    run_id = f"run-{skill_id}"
    result = asyncio.run(runner.run(
        run_id=run_id, tenant_id="demo", skill_id=skill_id,
        molecule="H 0 0 0; H 0 0 0.74", shots=512, sampler="gpu",
    ))
    assert result["status"] == "succeeded"
    steps = [entry["step"] for entry in runner.get_run("demo", run_id)["trajectory"]]
    assert steps[0] == "select_skill"
    assert steps[-1] == "report"


@requires_runtime
def test_gpu_run_writes_trajectory_and_real_energies(tmp_path):
    runner = _runner(tmp_path)
    result = asyncio.run(runner.run(
        run_id="run-1", tenant_id="demo", skill_id="chemflow-modeling",
        molecule="H 0 0 0; H 0 0 0.74", shots=2000, sampler="gpu",
    ))
    assert result["status"] == "succeeded"
    assert result["compute"]["node_id"] == "gpu-a100-0"
    # 真机/节点返回的 counts 守恒
    assert sum(result["counts"].values()) == 2000
    # 经典基准与量测能量一致（HF 参考态）
    assert result["measured_energy_hartree"] == pytest.approx(
        result["energies_hartree"]["hf"], abs=1e-6
    )
    traj = runner.get_run("demo", "run-1")["trajectory"]
    steps = [entry["step"] for entry in traj]
    assert steps[0] == "select_skill"
    assert "gpu_simulate" in steps
    assert steps[-1] == "report"
    # 轨迹文件真实落盘
    assert Path(result["trajectory_path"]).is_file()


def test_unknown_skill_records_failure(tmp_path):
    runner = _runner(tmp_path)
    result = asyncio.run(runner.run(
        run_id="run-x", tenant_id="demo", skill_id="does-not-exist",
        molecule="H 0 0; H 0 0.74",
    ))
    assert result["status"] == "failed"
    traj = runner.get_run("demo", "run-x")["trajectory"]
    assert traj[-1]["step"] == "validate_skill"
    assert traj[-1]["status"] == "failed"


def test_no_gpu_node_fails_honestly(tmp_path):
    runner = _runner(tmp_path, registry=_FakeRegistry(node_ids=()))
    result = asyncio.run(runner.run(
        run_id="run-nogpu", tenant_id="demo", skill_id="chemflow-rules",
        molecule="H 0 0 0; H 0 0 0.74",
    ))
    assert result["status"] == "failed"
    assert "GPU" in result["error"]


def test_tenant_isolation(tmp_path):
    runner = _runner(tmp_path)
    asyncio.run(runner.run(
        run_id="run-a", tenant_id="tenant-a", skill_id="chemflow-rules",
        molecule="H 0 0 0; H 0 0 0.74", shots=100,
    ))
    assert [r["run_id"] for r in runner.list_runs("tenant-a")] == ["run-a"]
    assert runner.list_runs("tenant-b") == []
    with pytest.raises(Exception):
        runner.get_run("tenant-b", "run-a")


def test_no_secrets_in_new_sources():
    """新增源码不得写死 API key/密码。"""
    candidates = [
        BASE_DIR / "backend/src/qap/agents/chemflow_skills.py",
        BASE_DIR / "backend/src/qap/agents/gpu_statevector_sim.py.tmpl",
        BASE_DIR / "backend/src/qap/api/routers/chemflow.py",
        BASE_DIR / "bundled_plugins/chemflow/chemflow_plugin/skill_driver.py",
    ]
    for path in candidates:
        text = path.read_text(encoding="utf-8")
        assert "LQCLOUD_API_KEY=" not in text
        assert "password" not in text.lower() or path.suffix == ".tmpl"
        assert "sk-" not in text


DRIVER = BASE_DIR / "bundled_plugins/chemflow/chemflow_plugin/skill_driver.py"
_H2O = "O 0 0 0; H 0.757 0 0.587; H -0.757 0 0.587"


def _cost_scan(payload: dict) -> dict:
    proc = subprocess.run(
        [str(BUNDLED_PY), str(DRIVER), "cost_scan"],
        input=json.dumps(payload), capture_output=True, text=True, timeout=300,
    )
    assert proc.returncode == 0, proc.stderr[-400:]
    return json.loads(proc.stdout.strip().splitlines()[-1])


@requires_runtime
def test_cost_scan_excludes_degenerate_one_orbital_point():
    """n_orb=1 的活性空间只有单一行列式（维度=1），必须被排除而非凑数。"""
    result = _cost_scan({"molecule": _H2O, "basis": "sto-3g",
                         "active_n_elec": 2, "repeats": 1})
    assert result["ok"] is True
    assert result["sizes"] and all(size >= 2 for size in result["sizes"])
    assert all(point.get("n_determinants", 2) > 1 for point in result["points"])
    assert 1 in result["excluded_degenerate"]
    # 非退化尺寸不足 3 个时，不得给出 log–log 拟合（拒绝两点凑 r²=1 的假精确）。
    if len(result["sizes"]) < 3:
        assert result["fit"] is None
        assert result["note"]


@requires_runtime
def test_cost_scan_larger_basis_yields_three_clean_points():
    """H₂O 用 6-31g 时至少 3 个非退化点（当前取 n_orb=2..6），并给出可信幂律。"""
    result = _cost_scan({"molecule": _H2O, "basis": "6-31g",
                         "active_n_elec": 2, "repeats": 1})
    assert result["ok"] is True
    assert result["sizes"][:3] == [2, 3, 4]
    assert len(result["sizes"]) >= 3
    assert [point["n_determinants"] for point in result["points"]][:3] == [4, 9, 16]
    assert result["fit"] is not None
    assert result["fit"]["n_points"] == len(result["points"])
