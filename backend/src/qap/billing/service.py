"""积分计费服务：定价、估算、扣费、充值、账本（模仿中转站按量计费）。

三类消费（单价来自 ``config.toml [billing]``，单位统一折算为"积分"）：
- ``chat``：token × ``points_per_1k_tokens``/1000；token 由字符估算。
- ``compute``：步骤墙钟秒 × ``points_per_cpu_second`` / ``points_per_gpu_second``。
- ``qpu``：量子步 shots × ``points_per_qpu_shot``。

以上金额再乘全局 ``multiplier``（管理员可运行时调整；0 = 暂停扣费）。

所有扣费都落一条账本（含 balance_after）。余额耗尽时：对话/提交前经
:meth:`require_positive` 抛 :class:`InsufficientCredits`（HTTP 402）。
"""

from __future__ import annotations

import math
import time
from datetime import UTC, datetime

from qap.billing.store import PointsStore
from qap.core.config import MAX_BILLING_MULTIPLIER, BillingConfig
from qap.core.errors import InsufficientCredits


def _now_iso() -> str:
    return datetime.now(UTC).isoformat()


class Billing:
    """平台积分账户与计费（进程内单例，落盘 JSON）。"""

    def __init__(self, config: BillingConfig, store: PointsStore) -> None:
        self._cfg = config
        self._store = store
        self._seq = 0

    # ---------- 配置/视图 ----------
    @property
    def enabled(self) -> bool:
        return self._cfg.enabled

    @property
    def multiplier(self) -> float:
        """当前全局积分使用倍率（1.0 = 原价）。"""
        return float(self._cfg.multiplier)

    def set_multiplier(self, value: float) -> float:
        """运行时设置全局使用倍率（admin）；非法值拒绝且保持旧值。

        :param value: 0..``MAX_BILLING_MULTIPLIER`` 的有限数；0 表示暂停扣费。
        :raises ValueError: NaN/±inf/负数/超过上限。
        """
        try:
            multiplier = float(value)
        except (TypeError, ValueError) as exc:
            raise ValueError("multiplier must be a finite number") from exc
        if (
            not math.isfinite(multiplier)
            or multiplier < 0
            or multiplier > MAX_BILLING_MULTIPLIER
        ):
            raise ValueError(
                f"multiplier must be finite and in [0, {MAX_BILLING_MULTIPLIER:g}]"
            )
        self._cfg.multiplier = round(multiplier, 6)
        return self._cfg.multiplier

    @property
    def model_multipliers(self) -> dict[str, float]:
        """各对话模型的倍率快照（未配置模型返回空表，计费时按 1×）。"""
        return dict(self._cfg.model_multipliers)

    def model_multiplier(self, model_ref: str | None) -> float:
        """读取某模型倍率；未知/私有模型按 1×（仍叠加全局倍率）。"""
        if not model_ref:
            return 1.0
        return float(self._cfg.model_multipliers.get(model_ref, 1.0))

    def set_model_multiplier(self, model_ref: str, value: float) -> float:
        """运行时设置某对话模型倍率（admin）；非法值拒绝且保持旧值。"""
        key = str(model_ref or "").strip()
        if not key:
            raise ValueError("model_ref must be non-empty")
        try:
            multiplier = float(value)
        except (TypeError, ValueError) as exc:
            raise ValueError("model multiplier must be a finite number") from exc
        if (
            not math.isfinite(multiplier)
            or multiplier < 0
            or multiplier > MAX_BILLING_MULTIPLIER
        ):
            raise ValueError(
                f"model multiplier must be finite and in [0, {MAX_BILLING_MULTIPLIER:g}]"
            )
        self._cfg.model_multipliers[key] = round(multiplier, 6)
        return self._cfg.model_multipliers[key]

    def _scaled(self, value: float) -> float:
        """按全局倍率折算，统一保留 6 位小数（与账本精度一致）。"""
        return round(float(value) * self._cfg.multiplier, 6)

    def pricing(self) -> dict:
        """给前端的定价表：基价、全局倍率与折算后的生效单价。"""
        return {
            "currency": self._cfg.currency,
            "initial_balance": self._cfg.initial_balance,
            "multiplier": self._cfg.multiplier,
            "base_points_per_1k_tokens": self._cfg.points_per_1k_tokens,
            "base_points_per_cpu_second": self._cfg.points_per_cpu_second,
            "base_points_per_gpu_second": self._cfg.points_per_gpu_second,
            "base_points_per_qpu_shot": self._cfg.points_per_qpu_shot,
            "base_min_qpu_charge": self._cfg.min_qpu_charge,
            "points_per_1k_tokens": self._scaled(self._cfg.points_per_1k_tokens),
            "points_per_cpu_second": self._scaled(self._cfg.points_per_cpu_second),
            "points_per_gpu_second": self._scaled(self._cfg.points_per_gpu_second),
            "points_per_qpu_shot": self._scaled(self._cfg.points_per_qpu_shot),
            "min_qpu_charge": self._scaled(self._cfg.min_qpu_charge),
            "chars_per_token": self._cfg.chars_per_token,
            "token_source": "estimated (chars/%g)" % self._cfg.chars_per_token,
            "model_multipliers": self.model_multipliers,
            "model_points_per_1k_tokens": {
                ref: self._scaled(self._cfg.points_per_1k_tokens * multiplier)
                for ref, multiplier in self._cfg.model_multipliers.items()
            },
        }

    # ---------- 账户 ----------
    def ensure(self, tenant_id: str) -> float:
        return self._store.ensure(tenant_id, self._cfg.initial_balance)["balance"]

    def balance(self, tenant_id: str) -> float:
        rec = self._store.get(tenant_id)
        if rec is None:
            return self.ensure(tenant_id)
        return float(rec["balance"])

    def ledger(self, tenant_id: str, limit: int = 100) -> list[dict]:
        rec = self._store.get(tenant_id) or {"ledger": []}
        return list(rec.get("ledger", []))[: max(1, int(limit))]

    def all_balances(self) -> dict[str, float]:
        return self._store.all_balances()

    # ---------- 估价 ----------
    def estimate_tokens(self, prompt_chars: int, completion_chars: int) -> int:
        total = max(0, int(prompt_chars)) + max(0, int(completion_chars))
        return int(math.ceil(total / self._cfg.chars_per_token))

    def chat_cost(self, tokens: int, model_ref: str | None = None) -> float:
        return self._scaled(
            tokens / 1000.0
            * self._cfg.points_per_1k_tokens
            * self.model_multiplier(model_ref)
        )

    def compute_cost(self, kind: str, seconds: float) -> float:
        rate = self._cfg.points_per_gpu_second if kind == "gpu" else self._cfg.points_per_cpu_second
        return self._scaled(max(0.0, float(seconds)) * rate)

    def qpu_cost(self, shots: int) -> float:
        """真机成本 = max(shots×单价, 每次运行底价)，再乘全局倍率。"""
        shots = max(0, int(shots))
        if shots <= 0:
            return 0.0
        variable = shots * self._cfg.points_per_qpu_shot
        return self._scaled(max(variable, self._cfg.min_qpu_charge))

    # ---------- 扣费 ----------
    def _entry(self, kind: str, detail: dict) -> dict:
        self._seq += 1
        return {"id": f"pl-{int(time.time()*1000)}-{self._seq}", "ts": _now_iso(),
                "kind": kind, "detail": detail}

    def charge(self, tenant_id: str, kind: str, amount: float, detail: dict | None = None) -> dict:
        """扣费（amount>=0）。返回 {charged, balance, disabled}。"""
        if not self.enabled:
            return {"charged": 0.0, "balance": self.balance(tenant_id), "disabled": True}
        amount = round(max(0.0, float(amount)), 6)
        if amount <= 0:
            return {"charged": 0.0, "balance": self.balance(tenant_id), "disabled": False}
        res = self._store.apply(
            tenant_id, initial_balance=self._cfg.initial_balance,
            amount=-amount, entry=self._entry(kind, dict(detail or {})),
        )
        return {"charged": amount, "balance": res["balance"], "disabled": False}

    def charge_chat(self, tenant_id: str, model_ref: str, prompt_chars: int, completion_chars: int) -> dict:
        tokens = self.estimate_tokens(prompt_chars, completion_chars)
        cost = self.chat_cost(tokens, model_ref)
        res = self.charge(tenant_id, "chat", cost, {
            "model": model_ref, "prompt_chars": int(prompt_chars),
            "completion_chars": int(completion_chars), "tokens": tokens,
            "source": "estimated",
        })
        res.update({"tokens": tokens, "cost": cost})
        return res

    def charge_task(self, tenant_id: str, breakdown: list[dict]) -> dict:
        """按步骤账单汇总扣费（每步含 kind 与 amount）。"""
        total = round(sum(float(b.get("amount", 0.0)) for b in breakdown), 6)
        if total <= 0:
            return {"charged": 0.0, "balance": self.balance(tenant_id), "breakdown": breakdown}
        res = self.charge(tenant_id, "task", total, {"steps": breakdown})
        res["breakdown"] = breakdown
        return res

    def topup(self, tenant_id: str, amount: float, by: str = "admin") -> dict:
        """充值（管理员）：增加积分并落账。"""
        amount = round(float(amount), 6)
        if amount <= 0:
            raise ValueError("topup amount must be positive")
        res = self._store.apply(
            tenant_id, initial_balance=self._cfg.initial_balance,
            amount=amount, entry=self._entry("topup", {"by": by}),
        )
        return {"balance": res["balance"], "entry": res["entry"]}

    # ---------- 准入 ----------
    def require_positive(self, tenant_id: str, *, action: str = "对话") -> None:
        """余额须 > 0 才允许发起消费；不足抛 InsufficientCredits（402）。"""
        if not self.enabled:
            return
        bal = self.balance(tenant_id)
        if bal <= 0:
            raise InsufficientCredits(
                f"{self._cfg.currency}不足：当前余额 {bal:g}，无法发起{action}。"
                f"请联系管理员充值后再试。"
            )
