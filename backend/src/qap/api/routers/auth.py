"""认证端点：邮箱验证码、注册、登录、当前用户与退出登录。

邮箱账号注册需通过 ``POST /auth/email/send-code`` 获取并提交邮件验证码；
登录只需邮箱（或历史用户名）+ 密码，无需验证码。
"""

from __future__ import annotations

import asyncio
from typing import Literal

from fastapi import APIRouter, Depends, Request, Response, status
from pydantic import BaseModel, Field

from qap.api.deps import extract_auth_token, get_state, require_principal
from qap.api.state import AppState
from qap.auth.service import AuthPrincipal, AuthResult
from qap.core.errors import ConflictError, ValidationFailed

router = APIRouter(tags=["auth"])


class RegisterRequest(BaseModel):
    """注册请求（邮箱登录：``email`` 为主；``username`` 仅作历史兼容别名）。"""

    email: str | None = Field(default=None, max_length=254)
    username: str | None = Field(default=None, max_length=254)
    password: str = Field(min_length=1, max_length=128)
    display_name: str | None = Field(default=None, max_length=80)
    #: 邮箱验证码（邮箱账号必填；历史用户名账号忽略）。
    verification_code: str | None = Field(default=None, max_length=12)

    def identifier(self) -> str:
        """取登录标识：优先 email（邮箱登录），退回 username（历史兼容）。"""
        return (self.email or self.username or "").strip()


class LoginRequest(BaseModel):
    """登录请求（可用邮箱或历史用户名；无需邮箱验证码）。"""

    email: str | None = Field(default=None, max_length=254)
    username: str | None = Field(default=None, max_length=254)
    password: str = Field(min_length=1, max_length=128)

    def identifier(self) -> str:
        """取登录标识：优先 email，退回 username。"""
        return (self.email or self.username or "").strip()


class SendCodeRequest(BaseModel):
    """POST /auth/email/send-code 请求体。"""

    email: str = Field(min_length=3, max_length=254)
    purpose: Literal["register"] = "register"


def _result_payload(result: AuthResult) -> dict:
    """令牌响应统一形状（明文令牌只在此处返回）。"""
    return {
        "token": result.token,
        "expires_at": result.expires_at,
        "user": result.principal.public(),
    }


def _clear_gpu_credentials(state: AppState, tenant_id: str) -> None:
    """新登录/退出都不继承上一次登录的 GPU 账号密码。"""
    for key in [k for k in state.gpu_credentials if k[0] == tenant_id]:
        state.gpu_credentials.pop(key, None)


@router.post("/auth/email/send-code", status_code=status.HTTP_202_ACCEPTED)
async def send_email_code(
    payload: SendCodeRequest, state: AppState = Depends(get_state)
) -> dict:
    """发送注册邮箱验证码（真实 SMTP 投递）。

    - 邮箱已注册 → 409，避免收码后才发现重复；
    - 60 秒内重复请求 → 429（Retry-After），验证码 10 分钟有效。
    """
    email = payload.email.strip()
    state.auth.validate_email(email)
    if state.auth.identifier_exists(email):
        raise ConflictError("该邮箱已注册过，请直接登录")
    await asyncio.to_thread(state.email_verification.issue, email, payload.purpose)
    return {
        "sent": True,
        "delivery": state.email_verification.delivery,
        "expires_in_seconds": state.email_verification.ttl_seconds,
        "resend_after_seconds": state.email_verification.resend_cooldown_seconds,
    }


@router.post("/auth/register", status_code=201)
async def register(payload: RegisterRequest, state: AppState = Depends(get_state)) -> dict:
    """注册新用户并直接签发会话令牌。

    邮箱账号必须先通过 ``/auth/email/send-code`` 获取并提交验证码；
    历史纯用户名账号保留无验证码的兼容路径。
    """
    identifier = payload.identifier()
    if not identifier:
        raise ValidationFailed("email is required")
    if "@" in identifier:
        state.auth.validate_email(identifier)
        # 重复邮箱在验码前即拒绝，给出「已注册过」的明确提示
        if state.auth.identifier_exists(identifier):
            raise ConflictError("该邮箱已注册过，请直接登录")
        if state.email_verification.enabled:
            if not (payload.verification_code or "").strip():
                raise ValidationFailed("verification_code is required")
            state.email_verification.verify(
                identifier, "register", payload.verification_code or ""
            )
    result = state.auth.register(identifier, payload.password, payload.display_name)
    _clear_gpu_credentials(state, result.principal.tenant_id)
    return _result_payload(result)


@router.post("/auth/login")
async def login(payload: LoginRequest, state: AppState = Depends(get_state)) -> dict:
    """邮箱（或历史用户名）+ 密码登录；无需邮箱验证码。

    凭据错误统一 401，避免账号枚举。
    """
    identifier = payload.identifier()
    if not identifier:
        raise ValidationFailed("email is required")
    if "@" in identifier:
        state.auth.validate_email(identifier)
    result = state.auth.login(identifier, payload.password)
    # 关闭网页后服务端令牌可能尚未撤销；新的登录会话必须重新询问 GPU 凭据。
    _clear_gpu_credentials(state, result.principal.tenant_id)
    return _result_payload(result)


@router.get("/auth/me")
async def me(principal: AuthPrincipal = Depends(require_principal)) -> dict:
    """当前注册用户信息（不含租户内部字段）。"""
    return {"user": principal.public(), "expires_at": principal.expires_at}


@router.post("/auth/logout", status_code=204)
async def logout(
    request: Request,
    state: AppState = Depends(get_state),
    _principal: AuthPrincipal = Depends(require_principal),
) -> Response:
    """撤销当前会话令牌（重复退出幂等）。"""
    state.auth.logout(extract_auth_token(request))
    # GPU 账号/密码只属于登录期内存；退出时一并清除，避免下一登录复用。
    _clear_gpu_credentials(state, _principal.tenant_id)
    return Response(status_code=204)
