"""积分账户持久化（JSON：``data/tenant_credits.json``）。

结构：``{tenant_id: {"balance": float, "ledger": [ {id, ts, kind, amount,
balance_after, detail}, ... ]}}``。账本按租户倒序最近若干条保留（防无限增长），
余额单独记，独立于账本截断。写入走临时文件 + 原子替换，避免半写坏档。
"""

from __future__ import annotations

import json
import os
import threading
from pathlib import Path
from typing import Any

MAX_LEDGER = 300


class PointsStore:
    """租户积分与账本的 JSON 存储（进程内加锁，原子落盘）。"""

    def __init__(self, path: Path) -> None:
        self._path = path
        self._lock = threading.Lock()
        self._data: dict[str, dict[str, Any]] = self._load()

    def _load(self) -> dict[str, dict[str, Any]]:
        if not self._path.exists():
            return {}
        try:
            raw = json.loads(self._path.read_text(encoding="utf-8"))
        except (json.JSONDecodeError, OSError):
            return {}
        return raw if isinstance(raw, dict) else {}

    def _flush(self) -> None:
        self._path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self._path.with_suffix(self._path.suffix + ".tmp")
        tmp.write_text(json.dumps(self._data, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(tmp, self._path)

    def get(self, tenant_id: str) -> dict[str, Any] | None:
        with self._lock:
            rec = self._data.get(tenant_id)
            return json.loads(json.dumps(rec)) if rec is not None else None

    def ensure(self, tenant_id: str, initial_balance: float) -> dict[str, Any]:
        """账户不存在则以 ``initial_balance`` 开户；返回账户快照。"""
        with self._lock:
            rec = self._data.get(tenant_id)
            if rec is None:
                rec = {"balance": float(initial_balance), "ledger": []}
                self._data[tenant_id] = rec
                self._flush()
            return {"balance": rec["balance"], "ledger": list(rec.get("ledger", []))}

    def apply(
        self,
        tenant_id: str,
        *,
        initial_balance: float,
        amount: float,
        entry: dict[str, Any],
    ) -> dict[str, Any]:
        """对账户余额叠加 ``amount``（正=充值/负=消费）并追加一条账目。"""
        with self._lock:
            rec = self._data.get(tenant_id)
            if rec is None:
                rec = {"balance": float(initial_balance), "ledger": []}
                self._data[tenant_id] = rec
            rec["balance"] = round(float(rec["balance"]) + float(amount), 6)
            record = dict(entry)
            record["amount"] = round(float(amount), 6)
            record["balance_after"] = rec["balance"]
            ledger = rec.setdefault("ledger", [])
            ledger.insert(0, record)
            if len(ledger) > MAX_LEDGER:
                del ledger[MAX_LEDGER:]
            self._flush()
            return {"balance": rec["balance"], "entry": record}

    def all_balances(self) -> dict[str, float]:
        with self._lock:
            return {tid: float(rec["balance"]) for tid, rec in self._data.items()}
