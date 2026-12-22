"""积分计费测试：PointsStore 原子落盘 + Billing 估价/扣费/充值/402 + 路由。

覆盖：账户懒开户、账本截断、chat/compute/qpu 估价、扣费与余额、admin
充值、余额耗尽 402、租户隔离、管理员守卫。
"""

from __future__ import annotations

from pathlib import Path

import httpx
import pytest

from qap.billing.service import Billing
from qap.billing.store import MAX_LEDGER, PointsStore
from qap.core.config import BillingConfig
from qap.core.errors import InsufficientCredits


def _billing(tmp_path: Path, **over) -> Billing:
    cfg = BillingConfig(**over)
    return Billing(cfg, PointsStore(tmp_path / "tenant_credits.json"))


# ---------- PointsStore ----------

def test_store_ensure_and_apply(tmp_path: Path):
    store = PointsStore(tmp_path / "c.json")
    bal = store.ensure("t1", initial_balance=100.0)["balance"]
    assert bal == 100.0
    res = store.apply("t1", initial_balance=100.0, amount=-30.0,
                      entry={"id": "x", "kind": "chat", "detail": {}})
    assert res["balance"] == 70.0
    assert res["entry"]["balance_after"] == 70.0
    assert store.all_balances()["t1"] == 70.0


def test_store_ledger_truncation(tmp_path: Path):
    store = PointsStore(tmp_path / "c.json")
    for i in range(MAX_LEDGER + 5):
        store.apply("t1", initial_balance=0.0, amount=0.0,
                    entry={"id": f"e{i}", "kind": "chat", "detail": {}})
    rec = store.get("t1")
    assert len(rec["ledger"]) == MAX_LEDGER
    # 倒序：最新在最前
    assert rec["ledger"][0]["id"] == f"e{MAX_LEDGER + 4}"


def test_store_persists_across_instances(tmp_path: Path):
    p = tmp_path / "c.json"
    PointsStore(p).apply("t1", initial_balance=10.0, amount=5.0,
                         entry={"id": "x", "kind": "topup", "detail": {}})
    reloaded = PointsStore(p)
    assert reloaded.all_balances()["t1"] == 15.0


# ---------- 资源归属（用户自带 API/服务器不计积分） ----------

def test_ownership_helpers():
    from qap.billing.ownership import is_user_owned_model_ref, is_user_owned_node

    assert is_user_owned_model_ref("u1", "user:u1:mine") is True
    assert is_user_owned_model_ref("u1", "user:u2:mine") is False
    assert is_user_owned_model_ref("u1", None) is False
    assert is_user_owned_model_ref("u1", "default") is False
    assert is_user_owned_node("u1", "u1") is True
    assert is_user_owned_node("u1", "u2") is False
    assert is_user_owned_node("u1", None) is False


def test_breakdown_skips_user_owned_nodes(tmp_path: Path):
    from types import SimpleNamespace
    from qap.billing.breakdown import build_breakdown

    b = _billing(tmp_path, points_per_cpu_second=0.02,
                 points_per_gpu_second=0.2, points_per_qpu_shot=0.1,
                 min_qpu_charge=50.0)
    nodes = {
        "cpu-shared": SimpleNamespace(kind="cpu", owner=None),
        "cpu-mine": SimpleNamespace(kind="cpu", owner="u1"),
        "gpu-theirs": SimpleNamespace(kind="gpu", owner="u2"),
        "qpu-1": SimpleNamespace(kind="qpu", owner=None),
    }
    class N:
        def find(self, nid):
            return nodes.get(nid)
    steps = [
        SimpleNamespace(id="s-1", kind="classical", node_id="cpu-shared", duration_ms=100000, workload=None),
        SimpleNamespace(id="s-2", kind="classical", node_id="cpu-mine", duration_ms=100000, workload=None),
        SimpleNamespace(id="s-3", kind="classical", node_id="gpu-theirs", duration_ms=100000, workload=None),
        SimpleNamespace(id="s-4", kind="quantum", node_id="qpu-1", duration_ms=0, workload={"shots": 1024}),
    ]
    task = SimpleNamespace(id="t-1", tenant_id="u1", steps=steps)
    rows = build_breakdown(task, b, N())
    ids = [r["step"] for r in rows]
    # 共享 CPU、他人 GPU（非本租户私有）、真机 → 计费；本租户私有节点 → 跳过
    assert ids == ["s-1", "s-3", "s-4"]
    assert rows[0]["kind"] == "cpu" and rows[0]["amount"] == 2.0      # 100s*0.02
    assert rows[1]["kind"] == "gpu" and rows[1]["amount"] == 20.0     # 100s*0.2
    assert rows[2]["kind"] == "qpu" and rows[2]["amount"] == 102.4    # 1024*0.1


# ---------- Billing 估价 ----------

def test_estimates(tmp_path: Path):
    b = _billing(tmp_path, chars_per_token=4.0, points_per_1k_tokens=1.0,
                 points_per_cpu_second=0.02, points_per_gpu_second=0.2,
                 points_per_qpu_shot=0.01, min_qpu_charge=0.0)
    assert b.estimate_tokens(8, 8) == 4  # (8+8)/4
    assert b.chat_cost(4000) == 4.0
    assert b.compute_cost("cpu", 100.0) == 2.0
    assert b.compute_cost("gpu", 10.0) == 2.0
    assert b.qpu_cost(1024) == 10.24


def test_chat_cost_uses_per_model_multiplier(tmp_path: Path):
    b = _billing(
        tmp_path,
        points_per_1k_tokens=1.0,
        model_multipliers={"claude": 1.5, "glm-5.3-flash": 0.5},
    )
    assert b.chat_cost(1000, "claude") == 1.5
    assert b.chat_cost(1000, "glm-5.3-flash") == 0.5
    # 未配置的私有/新模型按 1×，仍叠加全局倍率
    assert b.chat_cost(1000, "user:demo:mine") == 1.0

    assert b.set_model_multiplier("claude", 2.0) == 2.0
    assert b.chat_cost(1000, "claude") == 2.0
    pricing = b.pricing()
    assert pricing["model_multipliers"]["claude"] == 2.0
    assert pricing["model_points_per_1k_tokens"]["claude"] == 2.0


def test_qpu_min_charge_floor(tmp_path: Path):
    # 真机最低消费：少量 shot 也按底价（¥5 ≈ 50 积分）收
    b = _billing(tmp_path, points_per_qpu_shot=0.1, min_qpu_charge=50.0)
    assert b.qpu_cost(1) == 50.0        # 0.1 < 50 → 底价
    assert b.qpu_cost(100) == 50.0      # 10 < 50 → 底价
    assert b.qpu_cost(1024) == 102.4    # 102.4 > 50 → 按量
    assert b.qpu_cost(0) == 0.0         # 无 shot 不计


def test_multiplier_scales_all_costs_and_pricing(tmp_path: Path):
    """全局使用倍率作用于聊天/算力/真机，定价表同时反映实际倍率与生效单价。"""
    b = _billing(
        tmp_path, multiplier=2.0, chars_per_token=4.0,
        points_per_1k_tokens=1.0, points_per_cpu_second=0.02,
        points_per_gpu_second=0.2, points_per_qpu_shot=0.1,
        min_qpu_charge=50.0,
    )
    pricing = b.pricing()
    assert pricing["multiplier"] == 2.0
    assert pricing["base_points_per_1k_tokens"] == 1.0
    assert pricing["points_per_1k_tokens"] == 2.0
    assert pricing["points_per_cpu_second"] == 0.04
    assert pricing["points_per_gpu_second"] == 0.4
    assert pricing["points_per_qpu_shot"] == 0.2
    assert pricing["min_qpu_charge"] == 100.0
    assert b.chat_cost(4000) == 8.0
    assert b.compute_cost("cpu", 100.0) == 4.0
    assert b.compute_cost("gpu", 10.0) == 4.0
    assert b.qpu_cost(1) == 100.0        # 底价也乘倍率
    assert b.qpu_cost(1024) == 204.8


def test_multiplier_can_change_at_runtime(tmp_path: Path):
    """管理员运行时改倍率后，下一次估价立即采用新倍率（无需重启）。"""
    b = _billing(tmp_path, initial_balance=1000.0, points_per_1k_tokens=1.0)
    assert b.chat_cost(1000) == 1.0
    b.set_multiplier(0.5)
    assert b.pricing()["multiplier"] == 0.5
    assert b.chat_cost(1000) == 0.5
    b.set_multiplier(0.0)               # 0 = 暂停积分消耗
    assert b.chat_cost(1000) == 0.0
    b.set_multiplier(3.0)
    assert b.chat_cost(1000) == 3.0


def test_set_multiplier_rejects_invalid_values(tmp_path: Path):
    """非有限 / 负数 / 超过安全上限的倍率必须被拒绝，且不改变当前值。"""
    b = _billing(tmp_path, multiplier=1.5)
    for bad in (-0.01, float("nan"), float("inf"), 1000.01):
        with pytest.raises(ValueError):
            b.set_multiplier(bad)
    assert b.pricing()["multiplier"] == 1.5


# ---------- 扣费 / 充值 / 准入 ----------

def test_charge_chat_and_balance(tmp_path: Path):
    b = _billing(tmp_path, initial_balance=100.0, chars_per_token=1.0,
                 points_per_1k_tokens=1.0)
    res = b.charge_chat("t1", "default", prompt_chars=500, completion_chars=500)
    assert res["tokens"] == 1000
    assert res["cost"] == 1.0
    assert b.balance("t1") == 99.0
    assert b.ledger("t1")[0]["kind"] == "chat"


def test_charge_task_sums_breakdown(tmp_path: Path):
    b = _billing(tmp_path, initial_balance=100.0)
    res = b.charge_task("t1", [
        {"step": "s-1", "kind": "cpu", "seconds": 10.0, "amount": 0.5},
        {"step": "s-2", "kind": "qpu", "shots": 100, "amount": 1.0},
    ])
    assert res["charged"] == 1.5
    assert b.balance("t1") == 98.5


def test_topup(tmp_path: Path):
    b = _billing(tmp_path, initial_balance=10.0)
    res = b.topup("t1", 90.0, by="admin")
    assert res["balance"] == 100.0
    assert res["entry"]["kind"] == "topup"


def test_local_store_billing_multiplier_roundtrip(tmp_path: Path):
    """倍率持久化到 config.local.toml 的 [billing]，且保留既有小节。"""
    from qap.core.local_store import LocalConfigStore

    path = tmp_path / "config.local.toml"
    path.write_text('[server]\nport = 9000\n', encoding="utf-8")
    store = LocalConfigStore(path)
    store.set_billing_multiplier(1.75)
    data = store.load()
    assert data["server"]["port"] == 9000
    assert data["billing"]["multiplier"] == 1.75


def test_require_positive_raises_402(tmp_path: Path):
    b = _billing(tmp_path, initial_balance=0.0)
    with pytest.raises(InsufficientCredits):
        b.require_positive("t1", action="对话")


def test_disabled_billing_never_charges(tmp_path: Path):
    b = _billing(tmp_path, enabled=False)
    res = b.charge_chat("t1", "default", 1000, 1000)
    assert res["disabled"] is True
    assert res["charged"] == 0.0
    b.require_positive("t1")  # 不抛


def test_tenant_isolation(tmp_path: Path):
    b = _billing(tmp_path, initial_balance=100.0)
    b.charge_chat("t1", "default", 1000, 0)  # t1 消耗
    assert b.balance("t1") < 100.0
    assert b.balance("t2") == 100.0


# ---------- 路由（真实 app + httpx ASGI） ----------

def _router_config():
    from tests.test_api_integration import make_test_config

    cfg = make_test_config()
    # 把 demo 提升为 admin，便于测 admin 端点；other 仍为普通用户
    for t in cfg.tenancy.tenants:
        if t.id == "demo":
            t.role = "admin"
    return cfg


@pytest.fixture()
async def bundle(tmp_path: Path):
    from tests.test_api_integration import ClientBundle

    inst = ClientBundle(_router_config())
    # 用临时账本替换真实 data/tenant_credits.json，避免跨测试/污染仓库数据。
    inst.state.billing = Billing(
        BillingConfig(), PointsStore(tmp_path / "tenant_credits.json")
    )
    yield inst
    await inst.app.state.qap.shutdown()
    await inst.http.aclose()


ADMIN = {"Authorization": "Bearer demo-key"}
USER = {"Authorization": "Bearer other-key"}


async def test_route_me_credits(bundle):
    r = await bundle.http.get("/api/v1/me/credits", headers=USER)
    assert r.status_code == 200
    body = r.json()
    assert body["tenant_id"] == "other"
    assert body["balance"] == 1000.0
    assert body["pricing"]["currency"] == "积分"


async def test_route_admin_listing_and_topup(bundle):
    r = await bundle.http.get("/api/v1/admin/credits", headers=ADMIN)
    assert r.status_code == 200
    ids = {row["tenant_id"] for row in r.json()["tenants"]}
    assert {"demo", "other"} <= ids

    r2 = await bundle.http.post(
        "/api/v1/admin/credits/other/topup", headers=ADMIN, json={"amount": 50}
    )
    assert r2.status_code == 200
    assert r2.json()["balance"] == 1050.0


async def test_route_topup_unknown_tenant_404(bundle):
    r = await bundle.http.post(
        "/api/v1/admin/credits/ghost/topup", headers=ADMIN, json={"amount": 5}
    )
    assert r.status_code == 404


async def test_route_user_cannot_admin_topup(bundle):
    r = await bundle.http.post(
        "/api/v1/admin/credits/other/topup", headers=USER, json={"amount": 5}
    )
    assert r.status_code == 403


async def test_route_admin_updates_multiplier_and_persists(bundle, tmp_path):
    """admin 调倍率：立即影响定价/扣费并写入 config.local.toml。"""
    from qap.core.local_store import LocalConfigStore

    local_path = tmp_path / "config.local.toml"
    bundle.state.local_store = LocalConfigStore(local_path)

    r = await bundle.http.put(
        "/api/v1/admin/credits/multiplier", headers=ADMIN,
        json={"multiplier": 2.0},
    )
    assert r.status_code == 200, r.text
    assert r.json()["pricing"]["multiplier"] == 2.0
    assert r.json()["pricing"]["points_per_1k_tokens"] == 2.0
    assert bundle.state.billing.chat_cost(1000) == 2.0
    assert LocalConfigStore(local_path).load()["billing"]["multiplier"] == 2.0

    me = await bundle.http.get("/api/v1/me/credits", headers=USER)
    assert me.json()["pricing"]["multiplier"] == 2.0


async def test_route_admin_updates_model_multiplier_and_persists(bundle, tmp_path):
    from qap.core.local_store import LocalConfigStore

    local_path = tmp_path / "config.local.toml"
    bundle.state.local_store = LocalConfigStore(local_path)

    r = await bundle.http.put(
        "/api/v1/admin/credits/model-multiplier", headers=ADMIN,
        json={"ref": "glm-5.3", "multiplier": 0.7},
    )
    assert r.status_code == 200, r.text
    assert r.json()["ref"] == "glm-5.3"
    assert r.json()["pricing"]["model_multipliers"]["glm-5.3"] == 0.7
    assert LocalConfigStore(local_path).load()["billing"]["model_multipliers"]["glm-5.3"] == 0.7
    assert bundle.state.billing.chat_cost(1000, "glm-5.3") == 0.7

    me = await bundle.http.get("/api/v1/me/credits", headers=USER)
    assert me.json()["pricing"]["model_multipliers"]["glm-5.3"] == 0.7


async def test_route_user_cannot_update_model_multiplier(bundle):
    r = await bundle.http.put(
        "/api/v1/admin/credits/model-multiplier", headers=USER,
        json={"ref": "glm-5.3", "multiplier": 0.5},
    )
    assert r.status_code == 403


async def test_route_user_cannot_update_multiplier(bundle):
    r = await bundle.http.put(
        "/api/v1/admin/credits/multiplier", headers=USER,
        json={"multiplier": 2.0},
    )
    assert r.status_code == 403


async def test_route_rejects_invalid_multiplier(bundle, tmp_path):
    from qap.core.local_store import LocalConfigStore

    bundle.state.local_store = LocalConfigStore(tmp_path / "config.local.toml")
    for bad in (-1, 1001):
        r = await bundle.http.put(
            "/api/v1/admin/credits/multiplier", headers=ADMIN,
            json={"multiplier": bad},
        )
        assert r.status_code == 422, r.text
    assert bundle.state.billing.pricing()["multiplier"] == 1.0


async def test_route_chat_blocked_when_zero_balance(bundle):
    # 把 other 余额清零 → 发消息应 402
    bal = bundle.state.billing.balance("other")
    bundle.state.billing.charge("other", "task", bal, {"reason": "test"})
    assert bundle.state.billing.balance("other") <= 0
    # 需要先建会话
    r = await bundle.http.post(
        "/api/v1/conversations", headers=USER, json={"title": "t"}
    )
    cid = r.json()["id"]
    r2 = await bundle.http.post(
        f"/api/v1/conversations/{cid}/messages", headers=USER,
        json={"content": "hello"},
    )
    assert r2.status_code == 402
