"""节点执行客户端——后端调度器 → 计算节点 worker 的 HTTP 分发。

后端**只分发不执行**（v1.7）：classical 步的 code 经此客户端送达节点
机器上的 worker；结果（exit/stdout/实测时长/峰值 RSS）写回步骤。
不可达/超时 → WorkerUnreachable（调度器转 step.error，不崩平台）。
"""

from __future__ import annotations

from collections.abc import AsyncIterator
from typing import Any

import json

import httpx

from qap.compute.gpu_auth import GpuCredentialRejected


class WorkerUnreachable(RuntimeError):
    """节点 worker 不可达/超时/返回非 200——步骤级错误，非平台级。"""


class NodeWorkerClient:
    """单节点 worker 客户端（构造注入 httpx 客户端或 base_url）。"""

    def __init__(
        self,
        client_or_base: "httpx.AsyncClient | str | None" = None,
        *,
        base_url: str | None = None,
    ):
        """构造：注入 AsyncClient（测试/复用）或 base_url（部署直连）。"""
        if base_url is not None:
            self._http = httpx.AsyncClient(base_url=base_url, timeout=900.0)
            self._owns_http = True
        elif isinstance(client_or_base, str):
            self._http = httpx.AsyncClient(base_url=client_or_base, timeout=900.0)
            self._owns_http = True
        else:
            self._http = client_or_base or httpx.AsyncClient(timeout=900.0)
            self._owns_http = client_or_base is None

    async def execute(
        self,
        code: str,
        *,
        timeout_s: float = 120.0,
        packages: list[str] | None = None,
        credential: str | None = None,
        username: str | None = None,
        execution_id: str | None = None,
    ) -> dict[str, Any]:
        """分发执行；返回 worker 的结果 dict（形状见 node_worker.ExecuteResult）。"""
        headers: dict[str, str] | None = None
        if credential is not None and credential.strip():
            headers = {"X-QAP-GPU-Credential": credential}
            if username is not None and username.strip():
                headers["X-QAP-GPU-User"] = username
        try:
            resp = await self._http.post(
                "/execute",
                json={
                    "code": code,
                    "timeout_s": timeout_s,
                    "packages": packages or [],
                    "execution_id": execution_id,
                },
                headers=headers,
            )
        except httpx.HTTPError as exc:
            raise WorkerUnreachable(f"node worker unreachable: {exc}") from exc
        if resp.status_code == 401:
            raise GpuCredentialRejected(
                "GPU worker rejected the credential; enter the GPU password or access key again"
            )
        if resp.status_code != 200:
            raise WorkerUnreachable(
                f"node worker returned HTTP {resp.status_code}: {resp.text[:200]}"
            )
        return resp.json()

    async def execute_stream(
        self,
        code: str,
        *,
        timeout_s: float = 120.0,
        packages: list[str] | None = None,
        execution_id: str | None = None,
        memory_mib: int | None = None,
        output_limit_bytes: int | None = None,
        credential: str | None = None,
        username: str | None = None,
    ) -> AsyncIterator[dict[str, Any]]:
        """NDJSON 流式分发：逐条产出增量 stdout/stderr 与最终 result。"""
        headers: dict[str, str] | None = None
        if credential is not None and credential.strip():
            headers = {"X-QAP-GPU-Credential": credential}
            if username is not None and username.strip():
                headers["X-QAP-GPU-User"] = username
        payload = {
            "code": code,
            "timeout_s": timeout_s,
            "packages": packages or [],
            "execution_id": execution_id,
            "memory_mib": memory_mib,
            "output_limit_bytes": output_limit_bytes,
        }
        try:
            async with self._http.stream(
                "POST", "/execute/stream", json=payload, headers=headers,
                timeout=timeout_s + 30.0,
            ) as resp:
                if resp.status_code == 401:
                    raise GpuCredentialRejected(
                        "GPU worker rejected the credential; enter the GPU password or access key again"
                    )
                if resp.status_code != 200:
                    raise WorkerUnreachable(
                        f"node worker stream returned HTTP {resp.status_code}: "
                        + (await resp.aread()).decode("utf-8", "replace")[:200]
                    )
                async for line in resp.aiter_lines():
                    if not line.strip():
                        continue
                    yield json.loads(line)
        except httpx.HTTPError as exc:
            raise WorkerUnreachable(f"node worker unreachable: {exc}") from exc

    async def cancel(
        self,
        execution_id: str,
        *,
        credential: str | None = None,
        username: str | None = None,
    ) -> bool:
        """请求节点 worker 终止指定执行；不可达时返回 False 而不掩盖取消。"""
        headers: dict[str, str] | None = None
        if credential is not None and credential.strip():
            headers = {"X-QAP-GPU-Credential": credential}
            if username is not None and username.strip():
                headers["X-QAP-GPU-User"] = username
        try:
            resp = await self._http.post(
                f"/execute/{execution_id}/cancel",
                headers=headers,
                timeout=10.0,
            )
        except httpx.HTTPError:
            return False
        if resp.status_code != 200:
            return False
        return bool(resp.json().get("cancelled"))

    async def health(self) -> dict[str, Any]:
        """心跳（部署核对面：节点名 + Python 版本）。"""
        try:
            resp = await self._http.get("/health")
        except httpx.HTTPError as exc:
            raise WorkerUnreachable(f"node worker unreachable: {exc}") from exc
        if resp.status_code != 200:
            raise WorkerUnreachable(f"health returned HTTP {resp.status_code}")
        return resp.json()

    async def aclose(self) -> None:
        """释放自持连接（注入客户端时不持有生命周期）。"""
        if self._owns_http:
            await self._http.aclose()
