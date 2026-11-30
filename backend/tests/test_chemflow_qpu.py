"""ChemFlow 真机运行模块测试（全程离线：假适配器 + 假 driver，不触网）。

覆盖四类场景（AGENTS.md §2）：
1. 不变量：counts 总数 = shots；组能量 = Σ c_P<P>；基变换/测量门序；
2. 非法输入拒绝：无导出门电路 / shots 越界 / 无适配器 → ValidationFailed；
3. 负样本：云端 402 余额不足 → QpuInsufficientBalance（消息含报价与余额），
   HTTP 层映射为 402；跨租户读 job → 404；
4. 可观察行为：落盘一条真机记录，list_jobs 摘掉 counts，删除后 404。
"""

from __future__ import annotations

import json
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from qap.agents.chemflow_qpu import (
    ChemFlowQpu,
    group_energy,
    measurement_circuit,
)
from qap.agents.chemflow_skills import QpuInsufficientBalance
from qap.api.deps import get_state, require_tenant
from qap.api.errors import qap_error_handler
from qap.api.routers import chemflow as chemflow_router
from qap.core.config import TenantConfig
from qap.core.errors import NotFoundError, QapError, ValidationFailed
from qap.tenancy.service import TenantContext

N = 2
CIRCUIT = {
    "qubits": N,
    "operations": [
        {"gate": "X", "targets": [0]},
        {"gate": "MEASURE", "targets": [0, 1]},  # 旧 MEASURE 必须被剥掉
    ],
}


def _record() -> dict:
    """一条最小的分子轨迹（与 native 落盘结构一致的关键字段）。"""
    return {
        "run_id": "h2_test",
        "tenant_id": "demo",
        "molecule": "H 0 0 0; H 0 0 0.74",
        "formula": "H₂",
        "charge": 0,
        "basis": "sto-3g",
        "active": {"n_elec": 2, "n_orb": 1},
        "vqe": {
            "circuit": CIRCUIT,
            "n_gates": len(CIRCUIT["operations"]),
            "vqe_energy": -1.1,
            "fci_energy": -1.1,
            "hf_energy": -1.0,
        },
    }


class _FakeAdapter:
    """假 logicalcloud 适配器：返回确定 counts，或抛指定异常。"""

    def __init__(self, counts=None, raise_exc=None):
        self.counts = counts or {"00": 3, "11": 1}
        self.raise_exc = raise_exc
        self.submitted = []

    def submit(self, circuit, shots, backend):
        self.submitted.append({"circuit": circuit, "shots": shots, "backend": backend})
        if self.raise_exc is not None:
            raise self.raise_exc
        return SimpleNamespace(job_id=f"job-{len(self.submitted)}")

    def poll(self, job):
        return {"status": "completed"}

    def result_counts(self, job):
        return dict(self.counts)

    def list_backends(self):
        return [
            {"name": "MQ02", "status": "active", "type": "real_qpu", "qubits": 24},
            {"name": "AGate-100", "status": "offline", "type": "real_qpu", "qubits": 101},
        ]


class _FakeSkills:
    def __init__(self, adapter):
        self._cloud_adapter = adapter

    @property
    def has_qpu(self):
        return True

    async def _sample_qpu(self, circuit, shots, backend):
        """复用真机语义：submit → poll → result_counts（与 ChemFlowSkills 一致）。"""
        job = self._cloud_adapter.submit(circuit, shots, backend or "MQ02")
        self._cloud_adapter.poll(job)
        counts = self._cloud_adapter.result_counts(job)
        return {"job_id": job.job_id, "counts": counts, "status": {"status": "completed"}}


class _FakeNative:
    """假 native：get_run 返回固定记录，plan 结果由 driver 替身给出。"""

    def __init__(self, record):
        self.record = record
        self.calls = []

    def get_run(self, tenant_id, run_id):
        if self.record["tenant_id"] != tenant_id or self.record["run_id"] != run_id:
            raise NotFoundError("chemflow molecule run", run_id)
        return self.record

    async def _driver_call(self, command, payload, timeout=300):
        self.calls.append((command, payload))
        return {
            "ok": True,
            "n_qubits": N,
            "n_terms": 3,
            "n_groups": 2,
            "hf_mask": 0b01,
            "groups": [
                {  # 纯对角组：常数项 + 两个 Z 项
                    "sig": 3,
                    "paulis": ["Z", "Z"],
                    "abs_coeff_sum": 1.5,
                    "terms": [[1.0, ["I", "I"]], [0.5, ["Z", "I"]]],
                },
                {  # 非对角组：X⊗I
                    "sig": 1,
                    "paulis": ["X", "I"],
                    "abs_coeff_sum": 0.25,
                    "terms": [[0.25, ["X", "I"]]],
                },
            ],
        }


# ---------------------------------------------------------------------------
# 1) 不变量
# ---------------------------------------------------------------------------


def test_group_energy_matches_pauli_sum():
    """组能量必须等于 Σ c_P<P>，且用 counts 加权（shots 总和不变）。"""
    counts = {"00": 600, "01": 200, "10": 100, "11": 100}
    terms = [[1.0, ["I", "I"]], [0.5, ["Z", "I"]]]
    out = group_energy(counts, terms, N)
    # 默认 = 已标定的 lsb_first（键首字符是**逻辑比特 0**）：比特 0 为 1 的是
    # "10" 与 "11"，故 <Z_0> = (600 + 200 - 100 - 100)/1000 = 0.6 → 1.0 + 0.5·0.6 = 1.3。
    assert out["shots"] == 1000
    assert out["energy"] == pytest.approx(1.3)
    assert out["expectations"][1] == pytest.approx(0.6)
    # 显式 msb_first 解释给出 <Z_0> = 0.4（1.2），说明比特序由参数决定而非猜。
    rev = group_energy(counts, terms, N, bit_order="msb_first")
    assert rev["expectations"][1] == pytest.approx(0.4)
    assert rev["energy"] == pytest.approx(1.2)
    assert out["stderr"] >= 0.0


def test_group_energy_default_bit_order_is_the_calibrated_one():
    """回归：group_energy 的默认比特序必须与标定的 ``_BIT_ORDER`` 一致。

    历史 bug：submit 调 group_energy 时没传 bit_order，默认 msb_first，
    于是记录里 ``bit_order="lsb_first"``（HF 占比按 lsb 算）但**能量按 msb 算**，
    同一份 counts 被两种口径解释。
    """
    from qap.agents.chemflow_qpu import _BIT_ORDER

    counts = {"1000": 900, "0000": 100}
    terms = [[1.0, ["I", "I", "I", "I"]], [0.5, ["Z", "I", "I", "I"]]]
    out = group_energy(counts, terms, 4)
    # lsb：键首字符=比特 0 → 90% 的 shots 比特 0 为 1 → <Z_0> = 2·0.9−1 = −0.8
    # → 1.0 + 0.5·(−0.8) = 0.6；若按 msb 解释会得到 1.0 + 0.5·0.8 = 1.4。
    expected = 0.6 if _BIT_ORDER == "lsb_first" else 1.4
    assert out["energy"] == pytest.approx(expected)


def test_group_energy_uses_full_support_after_basis_rotation():
    """X/Y 比特经基变换后同样贡献 ±1 奇偶（把非 Z 当恒等是历史 bug）。

    1 比特例子：counts {"0": 700, "1": 300} 视为 [[1.0, ["X"]]] 的测量结果时，
    <X> = (700-300)/1000 = 0.4；若误按「只有 Z 参与」会得到 1.0。
    """
    out = group_energy({"0": 700, "1": 300}, [[1.0, ["X"]]], 1)
    assert out["energy"] == pytest.approx(0.4)
    # Y 组同理：|<Y>| 由同一批旋转后比特串决定
    out_y = group_energy({"0": 700, "1": 300}, [[1.0, ["Y"]]], 1)
    assert out_y["energy"] == pytest.approx(0.4)


def test_measurement_circuit_appends_basis_rotation_and_measure():
    circ = measurement_circuit(CIRCUIT, ["X", "Z"])
    ops = circ["operations"]
    assert circ["qubits"] == N
    assert [op["gate"] for op in ops] == ["X", "H", "MEASURE"]
    assert ops[-1]["targets"] == [0, 1]  # 全比特测量，经典位 i ← 比特 i


# ---------------------------------------------------------------------------
# 2) 非法输入拒绝
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_submit_without_circuit_raises(tmp_path):
    record = _record()
    record["vqe"]["circuit"] = {"qubits": N, "operations": []}
    qpu = ChemFlowQpu(_FakeNative(record), _FakeSkills(_FakeAdapter()), tmp_path)
    with pytest.raises(ValidationFailed, match="没有可导出的门电路"):
        await qpu.submit("demo", record, shots=100, backend="MQ02", groups=1)


@pytest.mark.asyncio
async def test_submit_rejects_out_of_range_shots(tmp_path):
    qpu = ChemFlowQpu(_FakeNative(_record()), _FakeSkills(_FakeAdapter()), tmp_path)
    with pytest.raises(ValidationFailed, match="shots"):
        await qpu.submit("demo", _record(), shots=0, backend="MQ02", groups=1)


@pytest.mark.asyncio
async def test_submit_without_adapter_raises(tmp_path):
    qpu = ChemFlowQpu(_FakeNative(_record()), None, tmp_path)
    with pytest.raises(ValidationFailed, match="unavailable"):
        await qpu.submit("demo", _record(), shots=10, backend=None, groups=1)


# ---------------------------------------------------------------------------
# 3) 负样本
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_insufficient_balance_surfaces_quote_and_balance(tmp_path):
    err = QpuInsufficientBalance(
        "HTTP 402 余额不足（QPU 'MQ02'）: 预估 ¥10.12，shots=1024，当前余额 ¥0.36",
        backend="MQ02", shots=1024, quoted=10.12, balance=0.36,
    )
    adapter = _FakeAdapter(raise_exc=err)
    qpu = ChemFlowQpu(_FakeNative(_record()), _FakeSkills(adapter), tmp_path)
    with pytest.raises(QpuInsufficientBalance) as excinfo:
        await qpu.submit("demo", _record(), shots=1024, backend="MQ02", groups=1)
    assert excinfo.value.code == "qpu_insufficient_balance"
    assert "10.12" in excinfo.value.message and "0.36" in excinfo.value.message


def test_cross_tenant_job_read_is_404(tmp_path):
    qpu = ChemFlowQpu(_FakeNative(_record()), _FakeSkills(_FakeAdapter()), tmp_path)
    with pytest.raises(NotFoundError):
        qpu.get_job("other-tenant", "job-1")


# ---------------------------------------------------------------------------
# 4) 可观察行为
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_submit_writes_record_and_list_strips_counts(tmp_path):
    adapter = _FakeAdapter()
    qpu = ChemFlowQpu(_FakeNative(_record()), _FakeSkills(adapter), tmp_path)
    entry = await qpu.submit("demo", _record(), shots=4, backend="MQ02", groups=2)
    assert entry["job_id"] == "job-1"
    assert entry["groups_requested"] == 2 and entry["groups_total"] == 2
    assert entry["coefficient_coverage"] == pytest.approx(1.0)
    # 每组一次真机提交：两次
    assert len(adapter.submitted) == 2
    # 对角组 counts 落盘；列表接口摘掉 counts
    assert entry["counts"] == {"00": 3, "11": 1}
    rows = qpu.list_jobs("demo")
    assert len(rows) == 1 and "counts" not in rows[0]
    # 其他租户拿到的是**副本**（tenant_id 改写、标 seeded_from），不是共享同一份
    other = qpu.list_jobs("other")
    assert len(other) == 1 and other[0]["tenant_id"] == "other"
    assert other[0]["seeded_from"] == "demo"
    # 删除后不可再读
    qpu.delete_job("demo", entry["job_id"])
    with pytest.raises(NotFoundError):
        qpu.get_job("demo", entry["job_id"])


@pytest.mark.asyncio
async def test_submitted_energy_uses_calibrated_bit_order(tmp_path):
    """落盘的真机能量必须按标定比特序（lsb_first）算，与 hf_probability 同口径。

    counts {"10": 1000}：lsb 解释 → idx=1 → 比特 0 占据 → <Z_0> = -1，
    对角组（[[1.0, I], [0.5, Z_0]]）能量 = 1.0 - 0.5 = 0.5；
    若误用 msb（旧的默认值）会得到 +1.5。
    """
    adapter = _FakeAdapter(counts={"10": 1000})
    qpu = ChemFlowQpu(_FakeNative(_record()), _FakeSkills(adapter), tmp_path)
    entry = await qpu.submit("demo", _record(), shots=1, backend="MQ02", groups=1)
    assert entry["bit_order"] == "lsb_first"
    assert entry["jobs"][0]["energy_hartree"] == pytest.approx(0.5)


@pytest.mark.asyncio
async def test_bit_order_is_fixed_by_calibration_not_guessed(tmp_path):
    """counts 比特序固定为 lsb_first（MQ02 标定实测），且两种解释都留档。

    反例动机：曾经用「HF 概率更大」的规则猜比特序——噪声把分布抹平后会选错，
    于是同一份 counts 被解释成另一个态。这里用「HF 概率为 0 的 counts」验证
    代码**不会**因为概率小就翻转比特序。
    """
    adapter = _FakeAdapter(counts={"00": 1})  # HF 掩码 0b01，两种解释下都为 0 次
    qpu = ChemFlowQpu(_FakeNative(_record()), _FakeSkills(adapter), tmp_path)
    entry = await qpu.submit("demo", _record(), shots=1, backend="MQ02", groups=1)
    assert entry["bit_order"] == "lsb_first"
    assert entry["hf_probability"] == pytest.approx(0.0)
    assert entry["hf_probability_alt"] == pytest.approx(0.0)
    assert "标定" in entry["bit_order_basis"]


def test_qpu_seed_cloned_once_per_tenant(tmp_path):
    """示例真机记录首次访问复制给新租户，改写 tenant_id，且只复制一次。"""
    seed = tmp_path / "qpu" / "demo"
    seed.mkdir(parents=True)
    (seed / "task_1.json").write_text(
        json.dumps({"job_id": "task_1", "tenant_id": "demo", "energy_hartree": -1.1}),
        encoding="utf-8")
    qpu = ChemFlowQpu(_FakeNative(_record()), _FakeSkills(_FakeAdapter()), tmp_path)
    rows = qpu.list_jobs("u-new")
    assert len(rows) == 1 and rows[0]["tenant_id"] == "u-new"
    # demo 自己的记录不被改写
    assert qpu.list_jobs("demo")[0]["tenant_id"] == "demo"
    # 清空后不再自动注入
    assert qpu.clear_jobs("u-new") == 1
    assert qpu.list_jobs("u-new") == []


@pytest.mark.asyncio
async def test_delete_and_clear_are_tenant_scoped(tmp_path):
    qpu = ChemFlowQpu(_FakeNative(_record()), _FakeSkills(_FakeAdapter()), tmp_path)
    await qpu.submit("demo", _record(), shots=2, backend="MQ02", groups=1)
    assert qpu.clear_jobs("other") == 0
    assert qpu.clear_jobs("demo") == 1


# ---------------------------------------------------------------------------
# HTTP 层：错误码 → 状态码 + 端点鉴权/租户
# ---------------------------------------------------------------------------


def _client(state) -> TestClient:
    app = FastAPI()
    app.include_router(chemflow_router.router, prefix="/api/v1")
    app.add_exception_handler(QapError, qap_error_handler)
    tenant = TenantContext(TenantConfig(
        id="demo", name="Demo", api_key="demo-key",
        max_concurrent_tasks=1, max_messages_per_day=10,
    ))
    app.dependency_overrides[get_state] = lambda: state
    app.dependency_overrides[require_tenant] = lambda: tenant
    return TestClient(app, raise_server_exceptions=False)


def test_http_qpu_balance_maps_to_402(tmp_path):
    err = QpuInsufficientBalance(
        "HTTP 402 余额不足: 预估 ¥10.12，当前余额 ¥0.36",
        backend="MQ02", shots=1024, quoted=10.12, balance=0.36,
    )

    class _Qpu:
        async def submit(self, *a, **kw):
            raise err

    state = SimpleNamespace(chemflow_native=_FakeNative(_record()), chemflow_qpu=_Qpu(),
                            chemflow_skills=None)
    resp = _client(state).post("/api/v1/chemflow/qpu/jobs",
                               json={"run_id": "h2_test", "shots": 1024})
    assert resp.status_code == 402
    body = resp.json()
    assert body["error"]["code"] == "qpu_insufficient_balance"
    assert "0.36" in body["error"]["message"]


def test_http_delete_molecule_404_for_unknown(tmp_path):
    class _Native:
        def delete_run(self, tenant_id, run_id):
            raise NotFoundError("chemflow molecule run", run_id)

    state = SimpleNamespace(chemflow_native=_Native(), chemflow_qpu=None, chemflow_skills=None)
    resp = _client(state).delete("/api/v1/chemflow/molecules/nope")
    assert resp.status_code == 404


# ---------------------------------------------------------------------------
# 5) 抗噪：默认提交「最小等价线路」（两比特门最少），可显式切回 UCCSD 拟设
# ---------------------------------------------------------------------------


def _record_with_min() -> dict:
    rec = _record()
    rec["vqe"]["circuit_min"] = {
        "qubits": N,
        "operations": [
            {"gate": "RY", "targets": [1], "theta": 0.2},
            {"gate": "CX", "controls": [0], "targets": [1]},
            {"gate": "MEASURE", "targets": [0, 1]},
        ],
    }
    rec["vqe"]["circuit_min_note"] = "抗噪最小等价线路（sparse-exact，保真度 1.000000）"
    return rec


@pytest.mark.asyncio
async def test_submit_defaults_to_minimal_circuit(tmp_path):
    """真机噪声主要来自两比特门 → 缺省提交最小等价线路，并如实记录来源与门数。"""
    adapter = _FakeAdapter()
    qpu = ChemFlowQpu(_FakeNative(_record_with_min()), _FakeSkills(adapter), tmp_path)
    entry = await qpu.submit("demo", _record_with_min(), shots=4, backend="MQ02", groups=1)
    assert entry["circuit_source"] == "min"
    assert entry["n_gates"] == 3                # min 线路 3 个门（含 MEASURE）
    assert entry["gates_ansatz"] == 2           # 拟设本体 2 个门（含 MEASURE）
    assert entry["n_two_qubit_gates"] == 1      # CX 计数（噪声主因）
    assert "最小等价" in (entry["circuit_source_note"] or "")
    # 提交给云端的确实是 min 线路（RY 起始，而不是拟设的 X 起始）
    assert adapter.submitted[0]["circuit"]["operations"][0]["gate"] == "RY"


@pytest.mark.asyncio
async def test_submit_can_use_ansatz_circuit(tmp_path):
    adapter = _FakeAdapter()
    qpu = ChemFlowQpu(_FakeNative(_record_with_min()), _FakeSkills(adapter), tmp_path)
    entry = await qpu.submit("demo", _record_with_min(), shots=4, backend="MQ02",
                             groups=1, circuit_source="ansatz")
    assert entry["circuit_source"] == "ansatz"
    assert entry["n_gates"] == 2
    assert adapter.submitted[0]["circuit"]["operations"][0]["gate"] == "X"


@pytest.mark.asyncio
async def test_submit_rejects_unknown_circuit_source(tmp_path):
    qpu = ChemFlowQpu(_FakeNative(_record()), _FakeSkills(_FakeAdapter()), tmp_path)
    with pytest.raises(ValidationFailed, match="circuit_source"):
        await qpu.submit("demo", _record(), shots=4, backend="MQ02", groups=1,
                         circuit_source="bogus")


@pytest.mark.asyncio
async def test_submit_falls_back_to_ansatz_when_no_min_circuit(tmp_path):
    """没有最小等价线路时（老记录）自动回落拟设本体，不报错。"""
    adapter = _FakeAdapter()
    qpu = ChemFlowQpu(_FakeNative(_record()), _FakeSkills(adapter), tmp_path)
    entry = await qpu.submit("demo", _record(), shots=4, backend="MQ02", groups=1)
    assert entry["circuit_source"] == "ansatz"
    assert entry["n_gates"] == 2


@pytest.mark.asyncio
async def test_submit_defaults_to_lean_circuit_when_available(tmp_path):
    """有「高压缩抗噪线路」（保真度 ≥0.99、能量偏差 ≤1 mHa）时默认用它——
    两比特门最少，是噪声环境下最可能测出数的那条。"""
    rec = _record_with_min()
    rec["vqe"]["circuit_lean"] = {
        "qubits": N,
        "operations": [
            {"gate": "RY", "targets": [0], "theta": 0.1},
            {"gate": "MEASURE", "targets": [0, 1]},
        ],
    }
    rec["vqe"]["circuit_lean_note"] = "高压缩抗噪线路（sparse-top1）：2 个门 / 0 个两比特门"
    adapter = _FakeAdapter()
    qpu = ChemFlowQpu(_FakeNative(rec), _FakeSkills(adapter), tmp_path)
    entry = await qpu.submit("demo", rec, shots=4, backend="MQ02", groups=1)
    assert entry["circuit_source"] == "lean"
    assert entry["n_gates"] == 2
    assert entry["n_two_qubit_gates"] == 0
    assert "高压缩" in (entry["circuit_source_note"] or "")

    # 显式选 min 仍然可用（两比特门多但保真度严格 1.0）
    entry_min = await qpu.submit("demo", rec, shots=4, backend="MQ02", groups=1,
                                 circuit_source="min")
    assert entry_min["circuit_source"] == "min"
    assert entry_min["n_two_qubit_gates"] == 1


@pytest.mark.asyncio
async def test_submit_reuses_identical_circuit_record(tmp_path):
    """同一条线路（同 run_id/backend/shots/组数）第二次提交复用历史记录，不再打真机。"""
    adapter = _FakeAdapter()
    qpu = ChemFlowQpu(_FakeNative(_record_with_min()), _FakeSkills(adapter), tmp_path)
    e1 = await qpu.submit("demo", _record_with_min(), shots=4, backend="MQ02",
                          groups=1, circuit_source="min")
    e2 = await qpu.submit("demo", _record_with_min(), shots=4, backend="MQ02",
                          groups=1, circuit_source="min")
    assert e2.get("reused") is True
    assert e2["job_id"] == e1["job_id"]
    assert e2["reused_from"] == e1["job_id"]
    assert len(adapter.submitted) == 1  # 第二次没有再提交真机
    # 换成不同内容的线路（ansatz）→ 指纹不同，需新跑一次
    e3 = await qpu.submit("demo", _record_with_min(), shots=4, backend="MQ02",
                          groups=1, circuit_source="ansatz")
    assert not e3.get("reused")
    assert len(adapter.submitted) == 2
