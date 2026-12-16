"""量子金融平台单点登录（v1.30）。

背景：量子金融（qFinanceCode）已作为左侧导航功能嵌入本平台（v1.29 同源代理）。
用户要求「他的登录也合在一起」——登录本平台后不应再在量子金融里单独登录。

做法：
- 本平台已登录用户（``require_principal``）调用 ``POST /api/v1/finance/session``，
  后端用该用户身份在量子金融上游（``/janus/user/login``）换取一个 JWT；
- 首次访问时自动在量子金融注册同名派生账号（用户名由平台 user_id 派生），
  随机密码保存在本平台私有数据目录 ``finance_sso_accounts.json``（gitignored
  data 目录，绝不入库）；
- 返回 ``{token, user}``，前端写入 localStorage 的 ``token`` / ``user-storage``
  （量子金融前端正是从这两处读登录态），iframe 打开即已登录；
- 令牌按 JWT ``exp`` 在进程内缓存，过期后重新登录。

上游地址与 v1.29 代理一致（``QAP_QFINANCE_UPSTREAM`` / 默认 janusq.zju.edu.cn）。
"""

from __future__ import annotations

import base64
import hashlib
import json
import secrets
import string
import time
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Depends
from fastapi.responses import JSONResponse

from qap.api import finance_proxy
from qap.api.deps import get_state, require_principal
from qap.api.state import AppState
from qap.auth.service import AuthPrincipal

router = APIRouter(prefix="/finance", tags=["finance"])

#: 上游量子金融 API 前缀（同源代理转发路径）。
_JANUS = "/janus"
#: 令牌提前量：剩余不足该秒数即视为过期并重新登录。
_EXPIRY_SKEW_SECONDS = 60
#: 进程内令牌缓存上限（超限直接清空，简单防泄漏）。
_TOKEN_CACHE_MAX = 1024

#: user_id → (token, expires_at_epoch, user_dict)
_TOKEN_CACHE: dict[str, tuple[str, float, dict[str, Any]]] = {}


class FinanceSsoStore:
    """平台 user_id → 量子金融账号（username/password）映射的 JSON 文件门面。"""

    def __init__(self, path: Path) -> None:
        self._path = Path(path)

    @property
    def path(self) -> Path:
        """存储文件路径（测试/调试用）。"""
        return self._path

    def _load(self) -> dict[str, dict[str, str]]:
        if not self._path.is_file():
            return {}
        try:
            data = json.loads(self._path.read_text(encoding="utf-8"))
        except (json.JSONDecodeError, OSError):
            return {}
        if not isinstance(data, dict):
            return {}
        return {
            str(k): {str(kk): str(vv) for kk, vv in v.items() if isinstance(v, dict)}
            for k, v in data.items()
            if isinstance(v, dict)
        }

    def get(self, user_id: str) -> dict[str, str] | None:
        """取某用户的量子金融账号（缺失 → None）。"""
        return self._load().get(user_id)

    def put(self, user_id: str, entry: dict[str, str]) -> None:
        """写入/覆盖某用户的量子金融账号。"""
        data = self._load()
        data[user_id] = dict(entry)
        self._path.parent.mkdir(parents=True, exist_ok=True)
        self._path.write_text(
            json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )


def derive_username(user_id: str) -> str:
    """由平台 user_id 确定性派生量子金融用户名（满足 4-20 位 [A-Za-z0-9_]）。"""
    return "qap_" + hashlib.sha256(user_id.encode("utf-8")).hexdigest()[:12]


def _generate_password() -> str:
    """随机 20 位强密码（含大写/小写/数字/特殊字符，满足上游默认密码策略）。"""
    body = "".join(
        secrets.choice(string.ascii_letters + string.digits) for _ in range(16)
    )
    return body + "Aa1!"  # 20 位，且保证大小写+数字+特殊字符


def _jwt_exp(token: str) -> float:
    """解析 JWT 的 exp（秒）；解析失败返回 0（视为立即过期）。"""
    try:
        payload = token.split(".")[1]
        payload += "=" * (-len(payload) % 4)
        data = json.loads(base64.urlsafe_b64decode(payload.encode("utf-8")))
        return float(data.get("exp", 0))
    except Exception:
        return 0.0


def _result(resp: Any) -> tuple[Any, str | None]:
    """拆上游信封 ``{returnCode, result, errorMessage}`` → (result, 错误消息)。"""
    try:
        data = resp.json()
    except ValueError:
        return None, "量子金融平台返回了无法解析的响应"
    if not isinstance(data, dict):
        return None, "量子金融平台返回了无法解析的响应"
    if data.get("returnCode") == 0:
        return data.get("result"), None
    return None, str(data.get("errorMessage") or "量子金融平台请求失败")


async def _login(client: Any, username: str, password: str) -> tuple[str | None, dict | None, str | None]:
    """调用上游登录：成功 → (token, user, None)。"""
    resp = await client.post(
        finance_proxy.upstream_base() + _JANUS + "/user/login",
        json={"username": username, "password": password},
    )
    result, err = _result(resp)
    if err or not isinstance(result, dict) or not result.get("token"):
        return None, None, err or "登录失败"
    return str(result["token"]), result.get("user") or {}, None


async def _register(client: Any, username: str, password: str, email: str) -> str | None:
    """调用上游注册；成功返回 None，失败返回错误消息。"""
    resp = await client.post(
        finance_proxy.upstream_base() + _JANUS + "/user/register",
        json={"username": username, "password": password, "email": email},
    )
    _, err = _result(resp)
    return err


def _mark_email(principal: AuthPrincipal) -> str:
    """注册用邮箱：优先平台邮箱，否则用派生用户名占位。"""
    if "@" in principal.username:
        return principal.username
    return f"{derive_username(principal.user_id)}@quantumagent.local"


async def ensure_session(principal: AuthPrincipal, store: FinanceSsoStore) -> tuple[dict | None, str | None]:
    """为已登录的平台用户准备量子金融会话：返回 ({token, user}, 错误消息)。"""
    cached = _TOKEN_CACHE.get(principal.user_id)
    if cached is not None and cached[1] - _EXPIRY_SKEW_SECONDS > time.time():
        return {"token": cached[0], "user": cached[2]}, None

    account = store.get(principal.user_id)
    client = finance_proxy._make_client()
    try:
        if account:
            token, user, _ = await _login(client, account["username"], account["password"])
            if token:
                return _remember(principal.user_id, token, user), None
            # 已有账号登录失败（上游侧账号可能被清理）→ 尝试重新注册
            err = await _register(
                client, account["username"], account["password"], _mark_email(principal)
            )
            if err:
                return None, err

        username = account["username"] if account else derive_username(principal.user_id)
        password = account["password"] if account else _generate_password()
        if not account:
            err = await _register(client, username, password, _mark_email(principal))
            if err:
                return None, err
            store.put(principal.user_id, {"username": username, "password": password})

        token, user, err = await _login(client, username, password)
        if not token:
            return None, err or "量子金融登录失败"
        return _remember(principal.user_id, token, user), None
    except Exception:  # noqa: BLE001 - 上游不可达等统一转 502
        return None, None
    finally:
        await client.aclose()


def _remember(user_id: str, token: str, user: dict | None) -> dict:
    """写入进程内缓存并返回会话响应。"""
    if len(_TOKEN_CACHE) >= _TOKEN_CACHE_MAX:
        _TOKEN_CACHE.clear()
    exp = _jwt_exp(token) or (time.time() + 1800)
    _TOKEN_CACHE[user_id] = (token, exp, user or {})
    return {"token": token, "user": user or {}}


@router.post("/session")
async def finance_session(
    principal: AuthPrincipal = Depends(require_principal),
    state: AppState = Depends(get_state),
) -> JSONResponse:
    """POST /api/v1/finance/session —— 取（必要时自动开通）当前用户的量子金融会话。"""
    store = state.finance_sso_store
    if store is None:  # pragma: no cover - 组装遗漏保护
        return JSONResponse(
            status_code=503, content={"detail": "量子金融登录尚未配置"}
        )
    session, err = await ensure_session(principal, store)
    if session is None:
        return JSONResponse(
            status_code=502,
            content={"detail": err or "量子金融平台暂不可用，请稍后再试"},
        )
    return JSONResponse(session)
