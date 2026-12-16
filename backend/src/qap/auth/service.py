"""用户注册、登录、令牌解析与用户租户绑定。

安全边界：
- 密码用 PBKDF2-HMAC-SHA256（随机 16 字节盐、390000 次迭代）派生；
- 登录令牌为 32 字节随机不透明串，服务端只存 SHA-256 摘要；
- 每个用户拥有独立 tenant_id，复用现有 Store 的租户过滤实现会话隔离。
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import re
import secrets
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Callable

from qap.auth.store import AuthStore, StoredSession, StoredUser
from qap.core.config import TenantConfig
from qap.core.errors import AuthError, ConflictError, ValidationFailed
from qap.tenancy.service import TenantService

#: 登录令牌有效期（产品默认 30 天）。
SESSION_TTL = timedelta(days=30)
#: PBKDF2 迭代次数（OWASP 2023 对 PBKDF2-HMAC-SHA256 的建议量级）。
PASSWORD_ITERATIONS = 390_000
#: 历史用户名（纯用户名登录时代的账号）：仅允许 ASCII 字母数字与 _. -，长度 3..64。
_USERNAME_RE = re.compile(r"^[A-Za-z0-9_.-]{3,64}$")
#: 邮箱登录标识：形如 name@domain.tld（长度上限 254，符合 RFC 5321 实践）。
_EMAIL_RE = re.compile(r"^[^@\s]{1,64}@[^@\s]+\.[^@\s]{2,}$")
#: 邮箱标识最大长度（RFC 5321 path 上限）。
_EMAIL_MAX_LEN = 254


def _duplicate_identifier_message(identifier: str) -> str:
    """重复注册的统一中文提示（重复邮箱直接提示已注册过）。"""
    if "@" in identifier:
        return "该邮箱已注册过，请直接登录"
    return "该用户名已被注册"


@dataclass(frozen=True)
class AuthPrincipal:
    """一次有效会话解析出的用户身份。"""

    user_id: str
    username: str
    display_name: str
    tenant_id: str
    expires_at: str

    def public(self) -> dict[str, str | None]:
        """可安全返回给前端的用户字段（不含摘要/密码）。

        ``email``：当登录标识本身是邮箱时返回它（新式邮箱账号）；历史纯用户名账号为 None。
        """
        return {
            "id": self.user_id,
            "username": self.username,
            "email": self.username if "@" in self.username else None,
            "display_name": self.display_name,
        }


@dataclass(frozen=True)
class AuthResult:
    """注册/登录结果：明文令牌只在本次响应返回，不落库。"""

    token: str
    expires_at: str
    principal: AuthPrincipal


def _password_digest(password: str, salt: bytes, iterations: int) -> str:
    """PBKDF2-HMAC-SHA256 派生值 → URL-safe Base64。"""
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, iterations)
    return base64.urlsafe_b64encode(digest).decode("ascii")


def _token_digest(token: str) -> str:
    """会话令牌摘要（数据库只存此值）。"""
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def _parse_time(value: str | datetime) -> datetime:
    """解析带时区的 ISO 时间；无时区按 UTC（兼容旧行与 datetime 值）。"""
    parsed = value if isinstance(value, datetime) else datetime.fromisoformat(value)
    return parsed if parsed.tzinfo is not None else parsed.replace(tzinfo=timezone.utc)


class AuthService:
    """认证服务：不解析 HTTP，只负责凭据、会话与用户租户注册。"""

    def __init__(
        self,
        store: AuthStore,
        tenants: TenantService,
        tenant_template: TenantConfig,
        *,
        admin_emails: set[str] | frozenset[str] = frozenset(),
        now_fn: Callable[[], datetime] | None = None,
    ) -> None:
        self._store = store
        self._tenants = tenants
        self._tenant_template = tenant_template
        #: 邮箱白名单 → 注册/登录时映射为 admin 租户角色（公开注册仍为 user）。
        self._admin_emails = {email.strip().casefold() for email in admin_emails}
        self._now_fn = now_fn or (lambda: datetime.now(timezone.utc))

    def register(self, username: str, password: str, display_name: str | None = None) -> AuthResult:
        """创建用户并立即签发登录令牌。

        :raises ValidationFailed: 邮箱（或历史用户名）/密码格式不合法。
        :raises ConflictError: 该登录标识已存在（大小写不敏感）。
        """
        normalized_name = username.strip()
        self._validate_identifier(normalized_name)
        self._validate_password(password)
        key = normalized_name.casefold()
        if self._store.get_user_by_key(key) is not None:
            raise ConflictError(_duplicate_identifier_message(normalized_name))

        user_id = f"usr-{secrets.token_hex(8)}"
        tenant_id = f"u-{user_id[4:]}"
        salt = secrets.token_bytes(16)
        now = self._now_fn().astimezone(timezone.utc)
        display = (display_name or normalized_name).strip() or normalized_name
        if len(display) > 80:
            raise ValidationFailed("display_name must be at most 80 characters")
        user = StoredUser(
            id=user_id,
            username=normalized_name,
            username_key=key,
            display_name=display,
            password_hash=_password_digest(password, salt, PASSWORD_ITERATIONS),
            password_salt=base64.urlsafe_b64encode(salt).decode("ascii"),
            password_iterations=PASSWORD_ITERATIONS,
            tenant_id=tenant_id,
            created_at=now.isoformat(timespec="seconds"),
        )
        try:
            self._store.add_user(user)
        except ValueError as exc:
            raise ConflictError(_duplicate_identifier_message(normalized_name)) from exc
        self._ensure_tenant(user)
        return self._issue_session(user)

    def identifier_exists(self, identifier: str) -> bool:
        """登录标识是否已注册（大小写不敏感）。"""
        return self._store.get_user_by_key(identifier.strip().casefold()) is not None

    def login(self, username: str, password: str) -> AuthResult:
        """校验用户名与密码并签发新令牌。

        :raises AuthError: 凭据错误（统一文案，避免用户名枚举）。
        """
        key = username.strip().casefold()
        user = self._store.get_user_by_key(key)
        if user is None:
            # 仍执行一次派生，降低未知用户名与错误密码的时序差异。
            _password_digest(password, b"qap-login-dummy", PASSWORD_ITERATIONS)
            raise AuthError("invalid username or password")
        salt = base64.urlsafe_b64decode(user.password_salt.encode("ascii"))
        candidate = _password_digest(password, salt, user.password_iterations)
        if not hmac.compare_digest(candidate, user.password_hash):
            raise AuthError("invalid username or password")
        self._ensure_tenant(user)
        return self._issue_session(user)

    def resolve_token(self, token: str | None) -> AuthPrincipal | None:
        """令牌 → 身份；未知/过期/用户不存在返回 None（供兼容 Key 回退）。"""
        if not token or not token.strip():
            return None
        token_hash = _token_digest(token)
        session = self._store.get_session(token_hash)
        if session is None:
            return None
        expires_at = _parse_time(session.expires_at)
        if expires_at <= self._now_fn().astimezone(timezone.utc):
            self._store.delete_session(token_hash)
            return None
        user = self._store.get_user_by_id(session.user_id)
        if user is None:
            self._store.delete_session(token_hash)
            return None
        self._ensure_tenant(user)
        return AuthPrincipal(
            user_id=user.id,
            username=user.username,
            display_name=user.display_name,
            tenant_id=user.tenant_id,
            expires_at=expires_at.isoformat(timespec="seconds"),
        )

    def logout(self, token: str) -> None:
        """撤销当前令牌（幂等）。"""
        if token.strip():
            self._store.delete_session(_token_digest(token))

    def _issue_session(self, user: StoredUser) -> AuthResult:
        """生成随机令牌并持久化摘要与过期时间。"""
        now = self._now_fn().astimezone(timezone.utc)
        expires = now + SESSION_TTL
        token = secrets.token_urlsafe(32)
        expires_at = expires.isoformat(timespec="seconds")
        self._store.add_session(
            StoredSession(
                token_hash=_token_digest(token),
                user_id=user.id,
                expires_at=expires_at,
                created_at=now.isoformat(timespec="seconds"),
            )
        )
        return AuthResult(
            token=token,
            expires_at=expires_at,
            principal=AuthPrincipal(
                user_id=user.id,
                username=user.username,
                display_name=user.display_name,
                tenant_id=user.tenant_id,
                expires_at=expires_at,
            ),
        )

    def _ensure_tenant(self, user: StoredUser) -> None:
        """把注册用户映射到独立租户（配额模板来自默认租户）。"""
        tenant = self._tenant_template.model_copy(
            update={
                "id": user.tenant_id,
                "name": user.display_name or user.username,
                # 内部占位 Key 不对外签发；会话令牌鉴权在 deps 层完成。
                "api_key": f"qap-user-session:{user.id}",
                "role": "admin" if user.username_key in self._admin_emails else "user",
                "enabled": True,
            }
        )
        self._tenants.ensure_tenant(tenant)

    @staticmethod
    def validate_email(email: str) -> None:
        """校验邮箱格式（邮箱注册/登录共用）。"""
        if len(email) > _EMAIL_MAX_LEN or _EMAIL_RE.fullmatch(email) is None:
            raise ValidationFailed("a valid email address is required")

    @classmethod
    def _validate_identifier(cls, identifier: str) -> None:
        """校验登录标识：含 '@' 视为邮箱（新注册必须邮箱），否则按历史用户名规则。

        兼容策略：历史纯用户名账号继续可登录/存在；新注册由前端强制提交邮箱，
        后端对邮箱做格式与长度校验。
        """
        if "@" in identifier:
            cls.validate_email(identifier)
            return
        if _USERNAME_RE.fullmatch(identifier) is None:
            raise ValidationFailed(
                "a valid email address is required (legacy usernames: 3-64 letters/digits/_ . -)"
            )

    @staticmethod
    def _validate_password(password: str) -> None:
        """密码长度限制（8..128）；禁止空白密码与超长 DoS 输入。"""
        if not isinstance(password, str) or not 8 <= len(password) <= 128:
            raise ValidationFailed("password must be between 8 and 128 characters")
