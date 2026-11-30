"""按租户隔离的模型渠道持久化（普通用户自建 API Key 的落点）。

与全局渠道池（config.toml + config.local.toml，admin 管理）分离：每个**租户
（注册用户即独立租户）**可拥有自己的私有渠道，互相隔离、且看不到彼此的 key。
文件结构 ``{ tenant_id: { ref: ModelConfig 字段 dict } }``；密钥仅存本文件内联，
gitignored（data/ 不纳入版本控制）。

内部引用采用命名空间 ``user:<tenant_id>:<ref>``，使全局 providers 表可无冲突地
同时容纳全局渠道与各租户私有渠道（runtime 按 model_ref 直接查表即可）。
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any


class TenantModelStore:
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
        for tenant_id, channels in data.items():
            if isinstance(channels, dict):
                out[str(tenant_id)] = {
                    str(ref): payload
                    for ref, payload in channels.items()
                    if isinstance(payload, dict)
                }
        return out

    def _save(self, data: dict[str, dict[str, dict[str, Any]]]) -> None:
        self._path.parent.mkdir(parents=True, exist_ok=True)
        self._path.write_text(
            json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )

    def load_all(self) -> dict[str, dict[str, dict[str, Any]]]:
        """全部租户 → (ref → ModelConfig 字段 dict)。"""
        return self._load()

    def tenant(self, tenant_id: str) -> dict[str, dict[str, Any]]:
        """某租户的私有渠道（缺失 → 空 dict）。"""
        return self._load().get(tenant_id, {})

    def upsert(self, tenant_id: str, ref: str, entry: dict[str, Any]) -> None:
        """写入/整体替换某租户的一个渠道条目。"""
        if not tenant_id or not ref or not isinstance(entry, dict):
            raise ValueError("tenant_id, ref and entry are required")
        data = self._load()
        data.setdefault(tenant_id, {})[ref] = entry
        self._save(data)

    def delete(self, tenant_id: str, ref: str) -> None:
        """删除某租户的一个渠道条目（不存在则无操作）。"""
        data = self._load()
        bucket = data.get(tenant_id)
        if bucket and ref in bucket:
            bucket.pop(ref, None)
            if not bucket:
                data.pop(tenant_id, None)
            self._save(data)
