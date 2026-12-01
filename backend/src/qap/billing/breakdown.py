"""任务步骤 → 积分账单明细（CPU/GPU 按墙面秒；量子按 shots）。

规则：落在**用户自带服务器**（私有节点，``owner == 租户``）上的步骤不计算力积分；
平台共享节点与真机（云端 QPU）照常计费。
"""

from __future__ import annotations

from typing import Any

from qap.billing.ownership import is_user_owned_node


def build_breakdown(task: Any, billing: Any, nodes: Any) -> list[dict]:
    """按步骤汇总账单行；返回每步 ``{step,kind,shots,seconds,amount}``。"""
    rows: list[dict] = []
    tenant_id = getattr(task, "tenant_id", None)
    for step in getattr(task, "steps", None) or []:
        kind = getattr(step, "kind", None)
        node_id = getattr(step, "node_id", None)
        node = None
        node_kind = None
        if node_id:
            node = nodes.find(node_id)
            node_kind = getattr(node, "kind", None) if node is not None else None
        # 用户自带服务器：该步落在本租户私有节点 → 不计算力积分。
        if node is not None and is_user_owned_node(
            tenant_id, getattr(node, "owner", None)
        ):
            continue
        if kind == "quantum" or node_kind == "qpu":
            shots = int((getattr(step, "workload", None) or {}).get("shots", 0) or 0)
            if shots <= 0:
                continue
            amount = billing.qpu_cost(shots)
            rows.append({"step": step.id, "kind": "qpu", "shots": shots,
                         "seconds": 0.0, "amount": amount})
            continue
        seconds = round(float(getattr(step, "duration_ms", None) or 0.0) / 1000.0, 3)
        if seconds <= 0:
            continue
        compute_kind = "gpu" if node_kind == "gpu" else "cpu"
        amount = billing.compute_cost(compute_kind, seconds)
        rows.append({"step": step.id, "kind": compute_kind, "seconds": seconds,
                     "shots": 0, "amount": amount})
    return rows
