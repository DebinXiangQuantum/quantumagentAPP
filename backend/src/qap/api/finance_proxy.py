"""量子金融平台反向代理（v1.29）。

把独立的量子金融平台（qFinanceCode，默认 https://janusq.zju.edu.cn）合并成
本平台左侧导航的一个功能：前端 iframe 走同源 ``/quantumFinance/``，其 API 走
同源 ``/janus/``，由本模块转发到上游部署。

为什么需要代理：
- qFinance 部署在校内地址（janusq.zju.edu.cn → 10.14.42.248），浏览器从公网
  源直接 iframe 会被 Chrome 的 Local Network Access 检查拦截；
- 同源代理后前端无需改动，也避免跨域/混合内容问题。

上游地址可用环境变量 ``QAP_QFINANCE_UPSTREAM`` 覆盖（默认见 ``DEFAULT_UPSTREAM``）。
失败行为：上游不可达 → 502 JSON，不影响平台其它接口。
"""

from __future__ import annotations

import os
import re
from urllib.parse import urljoin

import httpx
from fastapi import APIRouter, Request, Response
from fastapi.responses import JSONResponse, RedirectResponse

DEFAULT_UPSTREAM = "https://janusq.zju.edu.cn"
UPSTREAM_ENV = "QAP_QFINANCE_UPSTREAM"

#: 逐跳（hop-by-hop）头 + httpx 已自动解压/重算的头，不能透传。
_DROP_HEADERS = frozenset(
    {
        "connection",
        "keep-alive",
        "proxy-authenticate",
        "proxy-authorization",
        "te",
        "trailers",
        "transfer-encoding",
        "upgrade",
        "host",
        "content-length",
        "content-encoding",
        "accept-encoding",
    }
)

_METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]


def upstream_base() -> str:
    """上游基地址（去掉尾部斜杠）。"""
    return (os.environ.get(UPSTREAM_ENV) or DEFAULT_UPSTREAM).rstrip("/")


def _make_client() -> httpx.AsyncClient:
    """可测试替换点：测试里注入 httpx.MockTransport。"""
    return httpx.AsyncClient(timeout=60.0, follow_redirects=False)


#: 量子金融各页面的高度按「上方有 72px（移动端 64px）自带顶栏」写死为
#: ``calc(100vh - 72px)``。v1.32 起该顶栏在本平台里被隐藏（v1.35），
#: 视口高度全部可用 → 把这类视口高度改写为 ``100vh``，页面才能撑满 iframe。
_CSS_VH_RE = re.compile(rb"calc\(\s*100vh\s*-\s*(?:72|64)px\s*\)")


def rewrite_css(content: bytes) -> bytes:
    """把量子金融 CSS 里按「有顶栏」假设写的视口高度改为撑满（100vh）。"""
    return _CSS_VH_RE.sub(b"100vh", content)


def _is_css(headers) -> bool:
    return "text/css" in (headers.get("content-type") or "").lower()


async def _proxy(request: Request) -> Response:
    path = request.url.path
    if path == "/quantumFinance":
        return RedirectResponse(url="/quantumFinance/", status_code=307)

    base = upstream_base()
    target = base + path
    if request.url.query:
        target += "?" + request.url.query

    headers = {k: v for k, v in request.headers.items() if k.lower() not in _DROP_HEADERS}
    body = await request.body()

    client = _make_client()
    try:
        try:
            upstream = await client.request(
                request.method, target, headers=headers, content=body
            )
        except httpx.HTTPError:
            return JSONResponse(
                status_code=502,
                content={"detail": "量子金融平台暂不可用，请稍后再试"},
            )
    finally:
        await client.aclose()

    out_headers = {
        k: v for k, v in upstream.headers.items() if k.lower() not in _DROP_HEADERS
    }
    content = upstream.content
    if _is_css(upstream.headers):
        content = rewrite_css(content)
        # 上游对 hashed CSS 设了 immutable 长缓存；我们改了内容，必须让浏览器重新取
        # （否则旧缓存里还是 calc(100vh - 72px)，页面底部会空一截）。
        for header in ("etag", "expires", "last-modified"):
            out_headers.pop(header, None)
        out_headers["cache-control"] = "no-store"
    response = Response(
        content=content,
        status_code=upstream.status_code,
        headers=out_headers,
    )
    # 多条 Set-Cookie 需要逐个 append（dict 会覆盖）。
    for cookie in upstream.headers.get_list("set-cookie"):
        response.headers.append("set-cookie", cookie)
    return response


router = APIRouter(include_in_schema=False)

router.add_api_route(
    "/quantumFinance",
    _proxy,
    methods=["GET", "HEAD"],
)
router.add_api_route(
    "/quantumFinance/{rest:path}",
    _proxy,
    methods=_METHODS,
)
router.add_api_route(
    "/janus",
    _proxy,
    methods=_METHODS,
)
router.add_api_route(
    "/janus/{rest:path}",
    _proxy,
    methods=_METHODS,
)

__all__ = ["router", "upstream_base", "DEFAULT_UPSTREAM", "UPSTREAM_ENV"]
