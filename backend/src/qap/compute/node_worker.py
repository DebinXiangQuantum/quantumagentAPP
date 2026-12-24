"""计算节点执行器（node worker）——运行在 CPU/GPU 节点机器上的轻量服务。

部署语义（v1.7 平台能力）：classical 步携带 code 时，后端**只分发不执行**
——代码经 HTTP /execute 送至节点机器上的本 worker，由节点自己的 Python
环境真实执行（子进程 + 临时工作目录 + 可选 pip 装包 + 超时强杀）。真实
部署：`PYTHONPATH=src uvicorn qap.compute.node_worker:app --port 8301`
（或 create_worker_app 工厂）运行于每台计算节点。

v1.83：新增 /execute/stream（NDJSON 增量 stdout/stderr + 最终结果与 PNG），
供分子画板把计算直接分发到计算节点，同时保留实时日志。
"""

from __future__ import annotations

import asyncio
import base64
import hmac
import importlib.util
import json
import os
import queue
import signal
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path
from typing import Callable

from fastapi import FastAPI, Header, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field, field_validator

from qap.core.secrets import load_secrets_environment, secret_from_env

#: 单次执行输出截断上限（字节）——stdout/stderr 各自截断，防撑爆回包
OUTPUT_LIMIT_BYTES = 64 * 1024
#: 请求允许的最大超时（秒）——超出的按上限夹取（调度器另有全局步超时）
MAX_TIMEOUT_SECONDS = 900.0
_IMAGE_BYTES = 2 * 1024**2
_IMAGE_COUNT = 8

#: 节点子进程启动时注入的 sitecustomize：拦截 pyplot.show 保存 PNG 供画板展示。
_SITE_CUSTOMIZE = """
import importlib.machinery
import pathlib
import sys

_OUTDIR = pathlib.Path(__file__).resolve().parent


class _PlotLoader:
    def __init__(self, loader):
        self.loader = loader

    def create_module(self, spec):
        return self.loader.create_module(spec)

    def exec_module(self, module):
        self.loader.exec_module(module)

        def show(*args, **kwargs):
            for number in module.get_fignums()[:8]:
                module.figure(number).savefig(str(_OUTDIR / ("studio-figure-%s.png" % number)))

        module.show = show


class _PlotFinder:
    def find_spec(self, fullname, path=None, target=None):
        if fullname != "matplotlib.pyplot":
            return None
        spec = importlib.machinery.PathFinder.find_spec(fullname, path)
        if spec and spec.loader:
            spec.loader = _PlotLoader(spec.loader)
        return spec


sys.meta_path.insert(0, _PlotFinder())
"""


class ExecuteRequest(BaseModel):
    """一次代码执行请求（后端调度器 → 节点 worker）。"""

    code: str = Field(min_length=1)
    packages: list[str] = Field(default_factory=list)
    timeout_s: float = Field(gt=0)
    execution_id: str | None = Field(default=None, max_length=64)
    memory_mib: int | None = Field(default=None, ge=512, le=8192)
    output_limit_bytes: int | None = Field(default=None, ge=4096, le=2_000_000)

    @field_validator("packages")
    @classmethod
    def _reject_bad_package_names(cls, value: list[str]) -> list[str]:
        """包名校验：非空字符串；含空白/命令注入字符直接拒绝（422）。"""
        for name in value:
            if not isinstance(name, str) or not name.strip():
                raise ValueError("package names must be non-empty strings")
            if any(ch in name for ch in ";&|`$><\n"):
                raise ValueError(f"suspicious package name {name!r}")
        return value


class ExecuteResult(BaseModel):
    """执行结果（节点真实测量：子进程墙钟 + RUSAGE 峰值 RSS）。"""

    exit_code: int
    stdout: str
    stderr: str
    duration_ms: float
    peak_rss_mb: float | None = None
    timed_out: bool = False
    cancelled: bool = False
    installed_packages: list[str] = Field(default_factory=list)
    images: list[dict] = Field(default_factory=list)


def _terminate_process(proc: subprocess.Popen) -> None:
    """终止子进程及其进程组（节点为 Linux；其它平台退化为单进程 kill）。"""
    if proc.poll() is not None:
        return
    try:
        os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
    except (ProcessLookupError, PermissionError, OSError):
        try:
            proc.kill()
        except ProcessLookupError:
            pass


def _truncate(text: str, limit: int = OUTPUT_LIMIT_BYTES) -> str:
    """输出截断（保留尾部——错误栈通常在末尾）。"""
    if len(text.encode("utf-8", errors="replace")) <= limit:
        return text
    return "...[truncated]..." + text[-(limit // 2):]


def _collect_images(workdir: Path) -> list[dict]:
    """收集工作目录里的 PNG 图像（供画板展示 matplotlib show() 结果）。"""
    images: list[dict] = []
    try:
        for entry in sorted(workdir.iterdir()):
            if len(images) >= _IMAGE_COUNT:
                break
            if not entry.is_file() or entry.suffix.lower() != ".png":
                continue
            data = entry.read_bytes()
            if 0 < len(data) <= _IMAGE_BYTES and data.startswith(b"\x89PNG\r\n\x1a\n"):
                images.append({"name": entry.name, "data": base64.b64encode(data).decode("ascii")})
    except OSError:
        pass
    return images


def _limits(memory_mib: int | None, cpu_s: float):
    """节点子进程资源限制（仅 Linux 生效；画板作业显式传入 6144 MiB）。"""
    def apply() -> None:
        import resource
        if sys.platform != "linux":
            return
        if memory_mib:
            limit = memory_mib * 1024 * 1024
            resource.setrlimit(resource.RLIMIT_AS, (limit, limit))
        cpu_limit = max(1, int(cpu_s) + 2)
        resource.setrlimit(resource.RLIMIT_CPU, (cpu_limit, cpu_limit))
        resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
        resource.setrlimit(resource.RLIMIT_NPROC, (128, 128))
        resource.setrlimit(resource.RLIMIT_NOFILE, (128, 128))
    return apply


def create_worker_app(
    node_name: str = "compute-node",
    *,
    auth_token: str | None = None,
    auth_user: str | None = None,
) -> FastAPI:
    """构造节点 worker 应用（测试经 ASGITransport 直连；部署经 uvicorn）。"""

    app = FastAPI(title="QAP Node Worker", version="1.8.0")
    running_processes: dict[str, subprocess.Popen] = {}
    running_lock = threading.Lock()

    def check_auth(credential: str | None, user: str | None) -> None:
        """worker 配置访问 token 后校验请求头；未配置保持兼容。"""
        if not auth_token:
            return
        supplied = credential or ""
        supplied_user = user or ""
        user_ok = not auth_user or hmac.compare_digest(supplied_user, auth_user)
        if not supplied or not user_ok or not hmac.compare_digest(supplied, auth_token):
            raise HTTPException(status_code=401, detail="invalid GPU credential")

    def run_code(
        request: ExecuteRequest,
        *,
        on_output: Callable[[str, str], None] | None = None,
    ) -> ExecuteResult:
        timeout = min(request.timeout_s, MAX_TIMEOUT_SECONDS)
        limit = request.output_limit_bytes or OUTPUT_LIMIT_BYTES
        installed: list[str] = []
        # qchemflow 是 App 内预装运行时，没有 PyPI 包；qcl 可导入即视为已满足。
        def preinstalled(package: str) -> bool:
            name = package.split("==")[0].split(">=")[0].split("[")[0].strip().replace("-", "_")
            if name in {"qchemflow", "qcl"}:
                return True
            try:
                return importlib.util.find_spec(name) is not None
            except (ImportError, ValueError):
                return False

        needed = [p for p in request.packages if not preinstalled(p)]
        if needed:
            proc = subprocess.run(
                [sys.executable, "-m", "pip", "install", "--quiet", *needed],
                capture_output=True,
                text=True,
                timeout=timeout,
            )
            if proc.returncode != 0:
                return ExecuteResult(
                    exit_code=proc.returncode,
                    stdout=_truncate(proc.stdout, limit),
                    stderr=_truncate("pip install failed:\n" + proc.stderr, limit),
                    duration_ms=0.0,
                    installed_packages=[],
                )
            installed = list(needed)

        workdir = Path(tempfile.mkdtemp(prefix="qap-node-exec-"))
        script = workdir / "task.py"
        script.write_text(request.code, encoding="utf-8")
        # 让 matplotlib.pyplot.show() 在工作目录落地 PNG，与本机隔离沙箱行为一致。
        (workdir / "sitecustomize.py").write_text(_SITE_CUSTOMIZE, encoding="utf-8")

        import resource

        rss_before = resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss
        started = time.perf_counter()
        cancelled = False
        proc: subprocess.Popen | None = None
        buffers = {"stdout": "", "stderr": ""}
        buf_lock = threading.Lock()
        streams: list[threading.Thread] = []

        def drain(stream, name: str) -> None:
            try:
                while True:
                    chunk = stream.read(4096)
                    if not chunk:
                        break
                    with buf_lock:
                        room = limit - len(buffers[name].encode("utf-8", "replace"))
                        kept = chunk[:max(0, room)]
                        buffers[name] += kept
                    if on_output and kept:
                        on_output(name, kept)
            finally:
                try:
                    stream.close()
                except OSError:
                    pass

        env = os.environ.copy()
        # 节点 PYTHONPATH 提供 QCL 运行时；不能用 -I（会忽略 PYTHONPATH）。
        env["PYTHONPATH"] = str(workdir) + (os.pathsep + env["PYTHONPATH"] if env.get("PYTHONPATH") else "")
        env.setdefault("MPLBACKEND", "Agg")
        (workdir / ".mpl").mkdir(exist_ok=True)
        env["MPLCONFIGDIR"] = str(workdir / ".mpl")
        env.setdefault("OMP_NUM_THREADS", "1")
        env.setdefault("OPENBLAS_NUM_THREADS", "1")
        env.setdefault("MKL_NUM_THREADS", "1")
        try:
            proc = subprocess.Popen(
                [sys.executable, "-u", str(script)],
                env=env,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                cwd=str(workdir),
                start_new_session=True,
                preexec_fn=_limits(request.memory_mib, timeout),
            )
            if request.execution_id:
                with running_lock:
                    running_processes[request.execution_id] = proc
            for name, stream in (("stdout", proc.stdout), ("stderr", proc.stderr)):
                if stream is not None:
                    t = threading.Thread(target=drain, args=(stream, name), daemon=True)
                    t.start()
                    streams.append(t)
            proc.wait(timeout=timeout)
            timed_out = False
            exit_code = proc.returncode
            cancelled = exit_code < 0 and not getattr(proc, "_qap_timed_out", False)
        except subprocess.TimeoutExpired as exc:
            if proc is not None:
                proc._qap_timed_out = True  # type: ignore[attr-defined]
                _terminate_process(proc)
            timed_out = True
            exit_code = -1
            stderr = f"timeout after {timeout}s (killed)"
            if exc.stderr:
                stderr += "\n" + (exc.stderr.decode("utf-8", "replace") if isinstance(exc.stderr, bytes) else exc.stderr)
            with buf_lock:
                buffers["stderr"] += stderr
        finally:
            if proc is not None:
                proc.wait()
            for t in streams:
                t.join(timeout=2.0)
            if request.execution_id:
                with running_lock:
                    running_processes.pop(request.execution_id, None)

        duration_ms = (time.perf_counter() - started) * 1000.0
        rss_after = resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss
        peak_mb = round(max(rss_after, rss_before) / 1024.0, 1) or None
        with buf_lock:
            out = buffers["stdout"]
            err = buffers["stderr"]
        return ExecuteResult(
            exit_code=exit_code,
            stdout=_truncate(out, limit),
            stderr=_truncate(err, limit),
            duration_ms=round(duration_ms, 1),
            peak_rss_mb=peak_mb,
            timed_out=timed_out,
            cancelled=cancelled,
            installed_packages=installed,
            images=_collect_images(workdir),
        )

    @app.get("/health")
    async def health() -> dict:
        """心跳：节点名 + 节点 Python 版本（部署核对面）。"""
        return {
            "status": "ok",
            "node": node_name,
            "python": sys.version.split()[0],
        }

    @app.post("/execute", response_model=ExecuteResult)
    def execute(
        request: ExecuteRequest,
        gpu_credential: str | None = Header(default=None, alias="X-QAP-GPU-Credential"),
        gpu_user: str | None = Header(default=None, alias="X-QAP-GPU-User"),
    ) -> ExecuteResult:
        """在节点上真实执行代码（同步函数由 FastAPI 线程池承接，可并发取消）。"""
        check_auth(gpu_credential, gpu_user)
        return run_code(request)

    @app.post("/execute/stream")
    async def execute_stream(
        request: ExecuteRequest,
        gpu_credential: str | None = Header(default=None, alias="X-QAP-GPU-Credential"),
        gpu_user: str | None = Header(default=None, alias="X-QAP-GPU-User"),
    ) -> StreamingResponse:
        """NDJSON 流式执行：增量 stdout/stderr + 最终 result（画板实时日志）。"""
        check_auth(gpu_credential, gpu_user)
        events: queue.Queue[dict] = queue.Queue()

        def on_output(stream: str, text: str) -> None:
            events.put({"stream": stream, "text": text})

        def worker() -> None:
            try:
                result = run_code(request, on_output=on_output)
                events.put({"done": True, "result": result.model_dump()})
            except Exception as exc:
                events.put({"done": True, "error": str(exc)})

        threading.Thread(target=worker, daemon=True).start()

        async def generate():
            while True:
                item = await asyncio.to_thread(events.get)
                yield json.dumps(item, ensure_ascii=False) + "\n"
                if item.get("done"):
                    break

        return StreamingResponse(generate(), media_type="application/x-ndjson")

    @app.post("/execute/{execution_id}/cancel")
    def cancel_execution(
        execution_id: str,
        gpu_credential: str | None = Header(default=None, alias="X-QAP-GPU-Credential"),
        gpu_user: str | None = Header(default=None, alias="X-QAP-GPU-User"),
    ) -> dict:
        """终止指定执行 id 的进程组；幂等（已结束返回 cancelled=false）。"""
        check_auth(gpu_credential, gpu_user)
        with running_lock:
            proc = running_processes.get(execution_id)
        if proc is None or proc.poll() is not None:
            return {"execution_id": execution_id, "cancelled": False}
        _terminate_process(proc)
        return {"execution_id": execution_id, "cancelled": True}

    return app


#: uvicorn 部署入口（PYTHONPATH=src uvicorn qap.compute.node_worker:app）。
#: 与主应用一致采用惰性构造：测试导入工厂函数时不触碰开发机 secrets；真实
#: uvicorn 访问 ``app`` 时先从 secrets 目录加载凭据，再实例化 worker。
def __getattr__(name: str):
    if name == "app":
        load_secrets_environment()
        return create_worker_app(
            node_name=os.environ.get("QAP_NODE_NAME", "compute-node"),
            auth_token=secret_from_env("QAP_NODE_AUTH_TOKEN"),
            auth_user=secret_from_env("QAP_NODE_AUTH_USER"),
        )
    raise AttributeError(name)
