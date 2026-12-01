"""资源归属判定：用户自带的 API 渠道 / 服务器节点不计平台积分。

平台只对"平台提供"的模型渠道与算力节点计费：
- 对话：模型来自 **用户自己的私有渠道**（引用形如 ``user:<tenant>:<ref>``）→ 不扣分；
- 算力：步骤落在 **用户自己的私有节点**（``HardwareNode.owner == 租户``）→ 不扣分；
- 平台全局渠道 / 共享节点 / 真机（云端 QPU）仍按原口径计费。
"""

from __future__ import annotations


def is_user_owned_model_ref(tenant_id: str, model_ref: str | None) -> bool:
    """模型引用是否属于该租户的私有渠道（自带 API Key → 不计积分）。"""
    if not model_ref:
        return False
    return model_ref.startswith(f"user:{tenant_id}:")


def is_user_owned_node(tenant_id: str, owner: str | None) -> bool:
    """节点归属是否就是该租户（自带服务器 → 不计算力积分）。"""
    return owner is not None and owner == tenant_id
