"""QCL 量子化学语言（Python 内嵌 DSL）的真实执行桥。

QCL 是 ChemFlow 仓库 ``qcl/`` 目录下的一门 Python 内嵌量子化学语言：用户/
Agent 用 ``@qcl.workflow`` 装饰器把「分子 → SCF → 活性空间 → FCI/VQE/采样 →
估计值」写成一段 Python 程序，``compile()`` 生成可执行 ``Plan``，``run()``
返回带 provenance 的 ``Estimate``。

本模块把「Agent 写 QCL 源码 → 平台真实执行」落成子进程能力，安全边界：
- 只在 App 发现到的 QCL 运行时（独立 Python 3.11 venv，已 ``maturin`` 安装
  ``qcl-chemistry``）里跑；未发现时 :meth:`QclRunner.discover` 返回 ``None``，
  工具调用方如实报告不可用，绝不伪造数值；
- 每次执行写一个临时脚本，在配置的工作目录（默认 ``data/qcl``）内运行，
  带墙钟超时与输出截断；不注入任何密钥，不读取 App 私钥。
"""

from __future__ import annotations

import asyncio
import os
import subprocess
import shutil
import tempfile
import time
from pathlib import Path

from qap.core.config import ChemFlowConfig
from qap.core.errors import ValidationFailed


def _resolve_python(value: str) -> Path | None:
    """把配置里的 python 路径（或裸命令）解析为可执行文件。"""
    if not value:
        return None
    candidate = Path(value).expanduser()
    if candidate.parent == Path("."):
        found = shutil.which(value)
        return Path(found).resolve() if found else None
    if candidate.is_file() and os.access(candidate, os.X_OK):
        return candidate.resolve()
    return None


def _candidate_pythons(config: ChemFlowConfig, base_dir: Path) -> list[Path]:
    """按优先级给出 QCL 运行时的候选 python 解释器。

    顺序：显式配置 ``qcl_python`` → 环境变量 ``QAP_QCL_PYTHON`` →
    App 同级 ``Qchemflow/.venv``（本地开发与服务器同布局）。
    """
    cands: list[Path] = []
    for raw in (
        config.qcl_python,
        os.environ.get("QAP_QCL_PYTHON", ""),
    ):
        resolved = _resolve_python(raw)
        if resolved is not None:
            cands.append(resolved)
    # App 仓库根与 Qchemflow 检出同级（local: agent/, server: ~/）
    for base in (base_dir, base_dir.parent):
        cands.append(base / "Qchemflow" / ".venv" / "bin" / "python")
    return cands


def _probe_python(python: Path) -> bool:
    """在给定解释器里 ``import qcl``，成功返回 True（发现阶段的可用性探针）。

    用同步 ``subprocess.run``：``discover`` 在应用启动期（已处于事件循环内）调用，
    不能再用 ``asyncio.run``（会抛 "cannot be called from a running event loop"）。
    """
    try:
        proc = subprocess.run(
            [str(python), "-c", "import qcl"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=20,
        )
        return proc.returncode == 0
    except Exception:
        return False


class QclRunner:
    """QCL 源码执行器：写临时脚本 → 子进程运行 → 回传 stdout/stderr。"""

    def __init__(self, python: Path, workdir: Path, timeout_s: float, max_output_chars: int) -> None:
        self._python = python
        self._workdir = workdir
        self._timeout_s = timeout_s
        self._max_output_chars = max_output_chars

    @property
    def python(self) -> Path:
        return self._python

    @classmethod
    def discover(cls, config: ChemFlowConfig, base_dir: Path) -> "QclRunner | None":
        """发现可用的 QCL 运行时；导入 ``qcl`` 失败或全部候选缺失时返回 None。"""
        if not config.enabled:
            return None
        for python in _candidate_pythons(config, base_dir):
            if not python.is_file():
                continue
            if not _probe_python(python):
                continue
            workdir = Path(config.qcl_workdir)
            if not workdir.is_absolute():
                workdir = base_dir / workdir
            return cls(python, workdir, config.qcl_timeout_seconds, config.max_output_chars)
        return None

    async def run(self, code: str, timeout_s: float | None = None) -> dict:
        """在 QCL 运行时里执行一段源码，返回结构化结果（不抛业务错误）。"""
        if not code.strip():
            raise ValidationFailed("run_qcl requires non-empty 'code'")
        self._workdir.mkdir(parents=True, exist_ok=True)
        fd, path = tempfile.mkstemp(prefix="qcl_", suffix=".py", dir=self._workdir)
        script = Path(path)
        started = time.monotonic()
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as fh:
                fh.write(code)
            limit = float(timeout_s) if timeout_s else self._timeout_s
            env = dict(os.environ)
            env.setdefault("OMP_NUM_THREADS", "1")
            proc = await asyncio.create_subprocess_exec(
                str(self._python), str(script),
                cwd=str(self._workdir),
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
                env=env,
            )
            timed_out = False
            try:
                out_b, err_b = await asyncio.wait_for(proc.communicate(), timeout=limit)
            except asyncio.TimeoutError:
                timed_out = True
                proc.kill()
                out_b, err_b = await proc.communicate()
            elapsed = round(time.monotonic() - started, 3)
            stdout = (out_b or b"").decode("utf-8", "replace")
            stderr = (err_b or b"").decode("utf-8", "replace")
            if len(stdout) > self._max_output_chars:
                stdout = stdout[: self._max_output_chars] + "\n…[truncated]"
            if len(stderr) > self._max_output_chars:
                stderr = stderr[: self._max_output_chars] + "\n…[truncated]"
            return {
                "ok": (proc.returncode == 0 and not timed_out),
                "returncode": proc.returncode if not timed_out else None,
                "timed_out": timed_out,
                "elapsed_s": elapsed,
                "stdout": stdout,
                "stderr": stderr,
                "runtime": "qcl",
                "python": str(self._python),
            }
        finally:
            try:
                script.unlink()  # 删除临时脚本（用完即弃）
            except FileNotFoundError:
                pass


__all__ = ["QclRunner"]
