"""请求级依赖：状态容器访问、Bearer 鉴权与管理员守卫（契约 §5）。"""

from __future__ import annotations

from fastapi import Request

from qap.api.state import AppState
from qap.auth.service import AuthPrincipal
from qap.core.errors import AuthError, ForbiddenError
from qap.tenancy.service import TenantContext

#: Authorization 头的方案前缀（仅接受大小写敏感的 "Bearer"，与主流网关一致）
_BEARER_PREFIX = "Bearer "


def get_state(request: Request) -> AppState:
    """取应用级状态容器（main.create_app 挂在 app.state.qap）。"""
    state: AppState | None = getattr(request.app.state, "qap", None)
    if state is None:  # pragma: no cover - 组装错误保护
        raise RuntimeError("AppState not initialised on app.state.qap")
    return state


def extract_auth_token(request: Request) -> str:
    """按契约提取 Bearer 令牌；SSE 无头时回退 ``?api_key=``。

    存在 Authorization 头但方案不是 Bearer 时直接拒绝，避免双来源歧义。
    """
    header = request.headers.get("authorization", "")
    if header.startswith(_BEARER_PREFIX):
        api_key = header[len(_BEARER_PREFIX):].strip()
    elif not header:
        api_key = request.query_params.get("api_key", "")
    else:
        raise AuthError("Authorization header must be 'Bearer <api_key>'")
    if not api_key:
        raise AuthError(
            "Missing API key: use 'Authorization: Bearer <api_key>' header"
            " or '?api_key=' query parameter (SSE/EventSource)"
        )
    return api_key


def require_tenant(request: Request) -> TenantContext:
    """API Key → TenantContext（401/403 语义在 TenantService）。

    鉴权取值顺序（契约 §5 修订）：
    1. ``Authorization: Bearer <api_key>`` 头（权威，REST 客户端标准路径）；
    2. 头缺失时回退 ``?api_key=`` 查询参数——浏览器 ``EventSource`` 不支持
       自定义请求头（MDN），SSE 订阅只能走查询参数。
    头存在但不合法时**不会**回退到查询参数（避免坏头被参数"抢救"造成
    鉴权来源歧义）。

    已知权衡（原型接受，待生产收紧）：查询参数可能进入访问日志；生产部署
    应换用一次性 ticket 或 Cookie 方案，见 docs/ARCHITECTURE.md §13。
    """
    api_key = extract_auth_token(request)
    state = get_state(request)
    # 先解析注册用户会话；未知令牌再回退配置中的 legacy demo/admin Key。
    # 用户令牌对应的动态租户由 AuthService 在解析时幂等注册。
    principal = state.auth.resolve_token(api_key)
    if principal is not None:
        return state.tenants.authenticated_context(principal.tenant_id)
    return state.tenants.authenticate(api_key)


def require_principal(request: Request) -> AuthPrincipal:
    """仅接受注册用户会话的端点依赖（/auth/me、/auth/logout）。"""
    api_key = extract_auth_token(request)
    principal = get_state(request).auth.resolve_token(api_key)
    if principal is None:
        raise AuthError("invalid or expired user session")
    return principal


def require_admin(request: Request) -> TenantContext:
    """管理端点守卫（契约 §5 v1.2）：先鉴权（同 require_tenant 语义），
    再判角色——``role != admin`` → 403 ``{"error":{"code":"forbidden"}}``。

    前端隐藏管理分区只是 UX；**强制力在本依赖**（全部 /api/v1/admin/*
    端点挂载）。守卫先于端点自身校验：畸形 payload 的 user 请求也是 403。
    """
    tenant = require_tenant(request)
    if tenant.role != "admin":
        raise ForbiddenError(
            f"admin role required for /api/v1/admin/* endpoints "
            f"(tenant {tenant.tenant_id!r} has role {tenant.role!r})"
        )
    return tenant
