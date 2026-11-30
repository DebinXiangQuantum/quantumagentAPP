"""自定义计算节点持久化（admin 增删 GPU/CPU 节点的唯一落点）。

与 ``config.local.toml`` 分离：节点表是**列表**，而基底 ``[[hardware.nodes]]``
与本地覆盖层是「整体替换」语义——若把自定义节点写进 ``hardware.nodes`` 会
把基底 QPU/GPU/CPU 条目一并顶掉。因此自定义节点单独存一份 JSON，启动时
按 id 覆盖/追加合并进 ``hardware.nodes``（同 id 覆盖基底条目 = 编辑）。

文件只保存节点**配置**（无密钥本体）；``ssh_key`` 仅是 secrets/ssh 下的
密钥文件名，密码/私钥内容永不落此文件。
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any


class CustomNodeStore:
    """一个 JSON 文件的读-改-写门面（单进程假设，无并发锁）。"""

    def __init__(self, path: Path) -> None:
        self._path = Path(path)

    @property
    def path(self) -> Path:
        """存储文件路径（测试/管理 API 展示用）。"""
        return self._path

    def load(self) -> list[dict[str, Any]]:
        """读取自定义节点列表；文件不存在/损坏 → 空列表（不阻断启动）。"""
        if not self._path.is_file():
            return []
        try:
            data = json.loads(self._path.read_text(encoding="utf-8"))
        except (json.JSONDecodeError, OSError):
            return []
        nodes = data.get("nodes") if isinstance(data, dict) else data
        return [n for n in nodes if isinstance(n, dict) and n.get("id")] if isinstance(nodes, list) else []

    def save(self, nodes: list[dict[str, Any]]) -> None:
        """整份写回（自动建父目录）。"""
        self._path.parent.mkdir(parents=True, exist_ok=True)
        self._path.write_text(
            json.dumps({"nodes": nodes}, ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )

    def upsert(self, entry: dict[str, Any]) -> None:
        """写入/整体替换一个节点条目（按 id 匹配）。"""
        node_id = str(entry.get("id") or "")
        if not node_id:
            raise ValueError("custom node entry requires non-empty id")
        nodes = [n for n in self.load() if n.get("id") != node_id]
        nodes.append({**entry, "id": node_id})
        nodes.sort(key=lambda n: str(n.get("id")))
        self.save(nodes)

    def delete(self, node_id: str) -> None:
        """删除一个节点条目（不存在则无操作）。"""
        self.save([n for n in self.load() if n.get("id") != node_id])

    def ids(self) -> set[str]:
        """当前自定义节点 id 集合。"""
        return {str(n.get("id")) for n in self.load()}
