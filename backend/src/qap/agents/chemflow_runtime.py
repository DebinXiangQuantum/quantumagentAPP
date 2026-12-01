"""App 内 ChemFlow CLI 的真实子进程执行桥。

职责：
- 只发现 App ``bundled_plugins/chemflow`` 内的独立 Python 3.11 命令；
- 调用无签名的应用目录/草稿命令；
- 调用 Qchemflow ``agent run`` 执行人类已签名的任务，并读回 summary/report。

安全边界：本模块不会生成、读取或保存私钥，也不会替用户签名。Qchemflow
自身会验证 task 与 public key；平台只负责在配置的输出目录内创建运行目录。
"""

from __future__ import annotations

import asyncio
import json
import os
import shutil
import time
from pathlib import Path

from qap.core.config import ChemFlowConfig
from qap.core.errors import ValidationFailed
from qap.core.paths import resolve_data_dir, resolve_under_data_root


CHEMFLOW_AGENT_ID = "chemflow"


def _resolve_command(value: str) -> Path | None:
    """把绝对/相对路径或 PATH 中的裸命令名解析为可执行文件。"""
    candidate = Path(value).expanduser()
    if candidate.parent == Path("."):
        found = shutil.which(value)
        if found:
            return Path(found).resolve()
    if candidate.is_file() and os.access(candidate, os.X_OK):
        return candidate.resolve()
    return None


def _truncate(text: str, limit: int) -> str:
    """保留输出尾部，便于优先看到 CLI 错误。"""
    if len(text) <= limit:
        return text
    return f"[truncated {len(text) - limit} chars]\n{text[-limit:]}"


def _resolve_output_dir(raw: str, base_dir: Path, data_dir: Path | None) -> Path:
    """配置里的相对 output_dir 挂到数据根目录下（默认 <base_dir>/data）。"""
    root = Path(data_dir) if data_dir is not None else resolve_data_dir(base_dir)
    return resolve_under_data_root(raw, base_dir, root)


class ChemFlowRuntime:
    """Qchemflow CLI 的异步执行器（无内部可变状态）。"""

    def __init__(
        self,
        command: Path,
        output_dir: Path,
        *,
        timeout_seconds: float,
        max_output_chars: int,
    ) -> None:
        self.command = command.expanduser().resolve()
        self.output_dir = output_dir.expanduser().resolve()
        self.timeout_seconds = timeout_seconds
        self.max_output_chars = max_output_chars

    @classmethod
    def discover(
        cls, config: ChemFlowConfig, base_dir: Path, *, data_dir: Path | None = None
    ) -> "ChemFlowRuntime | None":
        """按配置/env/App 自带插件运行时顺序发现可执行命令。

        找不到命令时返回 None，而不是让整个平台启动失败；ChemFlow 子 Agent
        会在调用工具时收到明确不可用信息。禁止回退到 PATH 或相邻 Qchemflow
        源码树，确保部署行为只由 App 内代码决定。
        """
        if not config.enabled:
            return None
        explicit = config.command.strip() or os.environ.get("QAP_CHEMFLOW_COMMAND", "").strip()
        if explicit:
            command = _resolve_command(explicit)
        else:
            bundled = base_dir / "bundled_plugins/chemflow/.venv/bin/chemflow"
            command = _resolve_command(str(bundled))
        if command is None:
            return None
        output_dir = _resolve_output_dir(config.output_dir, base_dir, data_dir)
        return cls(
            command,
            output_dir,
            timeout_seconds=config.timeout_seconds,
            max_output_chars=config.max_output_chars,
        )

    async def _invoke(self, args: list[str], *, cwd: Path | None = None) -> tuple[int, str, str]:
        """执行 CLI；超时强制终止并返回结构化异常。"""
        env = dict(os.environ)
        env.setdefault("OMP_NUM_THREADS", "1")
        env.setdefault("PYTHONUNBUFFERED", "1")
        try:
            process = await asyncio.create_subprocess_exec(
                str(self.command),
                *args,
                cwd=str(cwd) if cwd else None,
                env=env,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
            )
        except OSError as exc:
            raise ValidationFailed(f"cannot start Qchemflow command {self.command}: {exc}") from exc
        try:
            stdout, stderr = await asyncio.wait_for(
                process.communicate(), timeout=self.timeout_seconds
            )
        except asyncio.TimeoutError as exc:
            process.kill()
            await process.communicate()
            raise ValidationFailed(
                f"Qchemflow command timed out after {self.timeout_seconds:g}s"
            ) from exc
        return (
            process.returncode,
            stdout.decode("utf-8", errors="replace"),
            stderr.decode("utf-8", errors="replace"),
        )

    async def catalog(self) -> dict:
        """返回 Qchemflow 应用目录（无签名、无计算）。"""
        code, stdout, stderr = await self._invoke(["app", "list"])
        if code != 0:
            raise ValidationFailed(
                "Qchemflow app list failed: "
                + _truncate((stderr or stdout).strip(), self.max_output_chars)
            )
        applications = []
        for line in stdout.splitlines():
            columns = line.rstrip("\n").split("\t")
            if len(columns) < 3 or not columns[0].strip():
                continue
            applications.append(
                {"id": columns[0].strip(), "name_zh": columns[1].strip(), "name_en": columns[2].strip()}
            )
        return {"applications": applications, "command": str(self.command)}

    async def draft(
        self,
        run_id: str,
        app_id: str,
        *,
        inputs: dict | None,
        parameters: dict | None,
        example: bool,
    ) -> dict:
        """生成未签名 TaskSpec 草稿并保存到平台运行目录。"""
        if not app_id.strip():
            raise ValidationFailed("chemflow_draft requires a non-empty 'app_id'")
        if inputs is not None and not isinstance(inputs, dict):
            raise ValidationFailed("chemflow_draft 'inputs' must be an object")
        if parameters is not None and not isinstance(parameters, dict):
            raise ValidationFailed("chemflow_draft 'parameters' must be an object")
        target = self.output_dir / "drafts" / run_id
        target.mkdir(parents=True, exist_ok=False)
        args = ["app", "draft", app_id, "--out", str(target)]
        if example:
            args.append("--example")
        if inputs:
            input_path = target / "inputs.json"
            input_path.write_text(json.dumps(inputs, ensure_ascii=False), encoding="utf-8")
            args.extend(["--input", str(input_path)])
        for key, value in (parameters or {}).items():
            args.extend(["--param", f"{key}={json.dumps(value, ensure_ascii=False)}"])
        code, stdout, stderr = await self._invoke(args)
        if code != 0:
            raise ValidationFailed(
                "Qchemflow app draft failed: "
                + _truncate((stderr or stdout).strip(), self.max_output_chars)
            )
        files = sorted(target.glob("*.json"))
        drafts = []
        for path in files:
            if path.name == "inputs.json":
                continue
            try:
                drafts.append(json.loads(path.read_text(encoding="utf-8")))
            except (OSError, json.JSONDecodeError) as exc:
                raise ValidationFailed(f"invalid Qchemflow draft {path}: {exc}") from exc
        return {
            "drafts": drafts,
            "files": [str(path) for path in files if path.name != "inputs.json"],
            "output": _truncate(stdout, self.max_output_chars),
        }

    async def run_signed(self, run_id: str, task_file: str, public_key_file: str) -> dict:
        """执行人类已签名的 Qchemflow 任务并读回报告。

        CLI 失败也返回结构化结果（含 exit_code/stderr/已有 summary），让
        ChemFlow Agent 能基于真实诊断修正，而不是得到一个不可观察的异常。
        """
        task_path = Path(task_file).expanduser().resolve()
        key_path = Path(public_key_file).expanduser().resolve()
        if not task_path.is_file():
            raise ValidationFailed(f"task_file is not a file: {task_path}")
        if not key_path.is_file():
            raise ValidationFailed(f"public_key_file is not a file: {key_path}")
        target = self.output_dir / "runs" / run_id
        target.mkdir(parents=True, exist_ok=False)
        started = time.perf_counter()
        code, stdout, stderr = await self._invoke(
            [
                "agent",
                "run",
                "--task",
                str(task_path),
                "--public-key",
                str(key_path),
                "--out",
                str(target),
                "--policy",
                "scripted",
            ]
        )
        summary = None
        report = ""
        summary_path = target / "summary.json"
        report_path = target / "report.md"
        if summary_path.is_file():
            try:
                summary = json.loads(summary_path.read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError):
                summary = None
        if report_path.is_file():
            report = report_path.read_text(encoding="utf-8", errors="replace")
        return {
            "exit_code": code,
            "duration_s": round(time.perf_counter() - started, 6),
            "decision": (summary or {}).get("decision"),
            "summary": summary,
            "report": _truncate(report, self.max_output_chars),
            "stdout": _truncate(stdout, self.max_output_chars),
            "stderr": _truncate(stderr, self.max_output_chars),
            "paths": {
                "run_dir": str(target),
                "summary": str(summary_path) if summary_path.is_file() else None,
                "report": str(report_path) if report_path.is_file() else None,
            },
        }


__all__ = ["CHEMFLOW_AGENT_ID", "ChemFlowRuntime"]
