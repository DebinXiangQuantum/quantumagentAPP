"""按租户隔离的私有计算节点持久化（普通用户自带服务器/SSH 密钥的落点）。

与全局节点（config.toml + custom_hardware_nodes.json，admin 管理）分离：每个
租户（注册用户）可登记**自己的** GPU/CPU 节点，互相隔离、看不到彼此的节点。
文件结构 ``{ tenant_id: { ref: HardwareNodeConfig 字段 dict } }``；``ssh_key``
仅是 secrets/ssh 下的密钥文件名，私钥本体不在平台侧。

注册表内部用命名空间 id ``user:<tenant>:<ref>`` 承载（避免多租户同 id 冲突），
并打上 ``owner=<tenant>``；分配器据此只把私有节点租给其所有者。
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any


class TenantNodeStore:
    """一个 JSON 文件的读-改-写门面（单进程假设，无并发锁）。"""

    def __init__(self, path: Path) -> None:
        self._path = Path(path)

    @property
    def path(self) -> Path:
        """存储文件路径（测试/调试用）。"""
        return self._path

    def _load(self) -> dict[str, dict[str, dict[str, Any]]]:
        """读取整份文件；缺失/损坏 → 空 dict（不阻断启动）。"""
        if not self._path.is_file():
            return {}
        try:
            data = json.loads(self._path.read_text(encoding="utf-8"))
        except (json.JSONDecodeError, OSError):
            return {}
        if not isinstance(data, dict):
            return {}
        out: dict[str, dict[str, dict[str, Any]]] = {}
        for tenant_id, nodes in data.items():
            if isinstance(nodes, dict):
                out[str(tenant_id)] = {
                    str(ref): payload
                    for ref, payload in nodes.items()
                    if isinstance(payload, dict)
                }
        return out

    def _save(self, data: dict[str, dict[str, dict[str, Any]]]) -> None:
        self._path.parent.mkdir(parents=True, exist_ok=True)
        self._path.write_text(
            json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )

    def load_all(self) -> dict[str, dict[str, dict[str, Any]]]:
        """全部租户 → (ref → 节点配置字段 dict)。"""
        return self._load()

    def tenant(self, tenant_id: str) -> dict[str, dict[str, Any]]:
        """某租户的私有节点（缺失 → 空 dict）。"""
        return self._load().get(tenant_id, {})

    def upsert(self, tenant_id: str, ref: str, entry: dict[str, Any]) -> None:
        """写入/整体替换某租户的一个节点条目。"""
        if not tenant_id or not ref or not isinstance(entry, dict):
            raise ValueError("tenant_id, ref and entry are required")
        data = self._load()
        data.setdefault(tenant_id, {})[ref] = entry
        self._save(data)

    def delete(self, tenant_id: str, ref: str) -> None:
        """删除某租户的一个节点条目（不存在则无操作）。"""
        data = self._load()
        bucket = data.get(tenant_id)
        if bucket and ref in bucket:
            bucket.pop(ref, None)
            if not bucket:
                data.pop(tenant_id, None)
            self._save(data)
