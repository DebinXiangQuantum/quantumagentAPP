"""邮箱验证码：签发、校验与 SMTP（或本地文件）投递。

安全约束：
- 验证码为 6 位随机数字，只保存 SHA-256 摘要；成功校验后立即消费；
- 按 (email, purpose) 限制重发冷却与最大尝试次数，防止暴力枚举；
- 配置 ``smtp_host`` 后经标准 SMTP 真实发信（465 → SSL，其余 → STARTTLS）；
  未配置时回退本地 ``outbox_dir`` 的 ``.eml``（仅开发/内网，不算真实投递）。
"""

from __future__ import annotations

import hashlib
import hmac
import math
import secrets as pysecrets
import smtplib
import threading
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from email.message import EmailMessage
from pathlib import Path
from typing import Callable, Protocol

from qap.core.config import EmailVerificationConfig
from qap.core.errors import ProviderError, QuotaError, ValidationFailed


class EmailSender(Protocol):
    """最小邮件投递协议（测试可注入捕获实现）。"""

    delivery: str

    def send(self, to: str, subject: str, body: str) -> None: ...


class FileEmailSender:
    """本地 .eml outbox 投递器（无 SMTP 时的开发回退）。"""

    delivery = "file"

    def __init__(self, directory: Path) -> None:
        self._dir = directory

    def send(self, to: str, subject: str, body: str) -> None:
        self._dir.mkdir(parents=True, exist_ok=True)
        message = EmailMessage()
        message["To"] = to
        message["From"] = "no-reply@quantumagent.local"
        message["Subject"] = subject
        message.set_content(body)
        stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
        path = self._dir / f"{stamp}-{pysecrets.token_hex(4)}.eml"
        path.write_text(message.as_string(), encoding="utf-8")
        path.chmod(0o600)


class SmtpEmailSender:
    """标准 SMTP 投递器（同步实现，调用方用线程池避免阻塞事件循环）。

    ``port == 465`` 使用隐式 TLS（``SMTP_SSL``）；否则按 ``starttls`` 决定是否
    STARTTLS。适配常见邮件服务商（如 mail.agentsworkforyou.com:465/587）。
    """

    delivery = "smtp"

    def __init__(
        self,
        *,
        host: str,
        port: int,
        username: str,
        password: str | None,
        from_addr: str,
        starttls: bool,
    ) -> None:
        self._host = host
        self._port = port
        self._username = username
        self._password = password
        self._from = from_addr
        self._starttls = starttls

    def send(self, to: str, subject: str, body: str) -> None:
        message = EmailMessage()
        message["To"] = to
        message["From"] = self._from
        message["Subject"] = subject
        message.set_content(body)
        if self._port == 465:
            client = smtplib.SMTP_SSL(self._host, self._port, timeout=20)
        else:
            client = smtplib.SMTP(self._host, self._port, timeout=20)
        with client as smtp:
            smtp.ehlo()
            if self._port != 465 and self._starttls:
                smtp.starttls()
                smtp.ehlo()
            if self._username:
                smtp.login(self._username, self._password or "")
            smtp.send_message(message)


def build_email_sender(config: EmailVerificationConfig, base_dir: Path) -> EmailSender:
    """按配置选择 SMTP 或本地文件投递。"""
    import os

    if config.smtp_host.strip():
        from_addr = config.smtp_from.strip() or config.smtp_username.strip()
        if not from_addr:
            raise ValueError(
                "auth.email_verification.smtp_from (or smtp_username) is required when smtp_host is set"
            )
        return SmtpEmailSender(
            host=config.smtp_host.strip(),
            port=config.smtp_port,
            username=config.smtp_username.strip(),
            password=os.environ.get(config.smtp_password_env, "").strip() or None,
            from_addr=from_addr,
            starttls=config.smtp_starttls,
        )
    return FileEmailSender(base_dir / config.outbox_dir)


@dataclass
class _PendingCode:
    """单条待校验验证码（仅内存；重启即失效）。"""

    digest: str
    expires_at: datetime
    last_sent: datetime
    attempts: int = 0


def _digest(email_key: str, purpose: str, code: str) -> str:
    """验证码摘要：绑定邮箱与用途，避免跨场景复用。"""
    return hashlib.sha256(f"{email_key}\0{purpose}\0{code}".encode("utf-8")).hexdigest()


class EmailVerificationService:
    """签发/校验邮箱验证码；发送器可注入以支持测试。"""

    def __init__(
        self,
        config: EmailVerificationConfig,
        *,
        sender: EmailSender | None = None,
        base_dir: Path | None = None,
        now_fn: Callable[[], datetime] | None = None,
    ) -> None:
        self._cfg = config
        self._sender = sender or build_email_sender(config, base_dir or Path.cwd())
        self._now_fn = now_fn or (lambda: datetime.now(timezone.utc))
        self._pending: dict[tuple[str, str], _PendingCode] = {}
        self._lock = threading.Lock()

    @property
    def enabled(self) -> bool:
        return self._cfg.enabled

    @property
    def delivery(self) -> str:
        return self._sender.delivery

    @property
    def ttl_seconds(self) -> int:
        return self._cfg.code_ttl_seconds

    @property
    def resend_cooldown_seconds(self) -> int:
        return self._cfg.resend_cooldown_seconds

    def issue(self, email: str, purpose: str) -> None:
        """生成并发送验证码；冷却期内重发 → 429。"""
        if not self.enabled:
            raise ValidationFailed("email verification is disabled")
        key = (email.strip().casefold(), purpose)
        now = self._now_fn().astimezone(timezone.utc)
        with self._lock:
            pending = self._pending.get(key)
            if pending is not None:
                elapsed = (now - pending.last_sent).total_seconds()
                wait = self._cfg.resend_cooldown_seconds - elapsed
                if wait > 0:
                    raise QuotaError(
                        f"verification code requested too frequently; retry in {math.ceil(wait)}s",
                        retry_after_seconds=max(1, math.ceil(wait)),
                    )
            code = f"{pysecrets.randbelow(1_000_000):06d}"
            self._pending[key] = _PendingCode(
                digest=_digest(key[0], purpose, code),
                expires_at=now + timedelta(seconds=self._cfg.code_ttl_seconds),
                last_sent=now,
            )
        try:
            self._sender.send(
                email.strip(),
                "QuantumAgent 邮箱验证码",
                f"您的验证码是 {code}，{self._cfg.code_ttl_seconds // 60} 分钟内有效。"
                "如非本人操作请忽略此邮件。",
            )
        except Exception as exc:  # 发送失败不留下"可校验但用户收不到"的死码
            with self._lock:
                self._pending.pop(key, None)
            raise ProviderError("failed to send verification email") from exc

    def verify(self, email: str, purpose: str, code: str) -> None:
        """校验并消费验证码；错误/过期/尝试过多 → 422。"""
        key = (email.strip().casefold(), purpose)
        now = self._now_fn().astimezone(timezone.utc)
        with self._lock:
            pending = self._pending.get(key)
            if pending is None:
                raise ValidationFailed("verification code expired or not requested")
            if now >= pending.expires_at:
                self._pending.pop(key, None)
                raise ValidationFailed("verification code expired")
            if pending.attempts >= self._cfg.max_attempts:
                self._pending.pop(key, None)
                raise ValidationFailed("too many verification attempts")
            pending.attempts += 1
            supplied = _digest(key[0], purpose, (code or "").strip())
            if not hmac.compare_digest(pending.digest, supplied):
                if pending.attempts >= self._cfg.max_attempts:
                    self._pending.pop(key, None)
                raise ValidationFailed("invalid verification code")
            self._pending.pop(key, None)
