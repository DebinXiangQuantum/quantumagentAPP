"""集中读取 ``secrets/`` 中的凭据文件（唯一来源，源码不落密钥）。

约定：

* ``*.env`` 文件按文件名排序加载为进程环境变量；已存在的显式环境变量
  优先（便于 systemd/容器临时覆盖），文件内容绝不回显；
* 节点 worker 等单值凭据可使用 ``<ENV_NAME>_FILE`` 指向 secrets 中的文件，
  文件引用优先于同名内联环境变量；
* 代码只接收相对 secrets 根的文件名；绝对路径与 ``..`` 越界一律拒绝。

本模块只负责读取与解析，不负责生成、轮换或写回凭据。
"""

from __future__ import annotations

import os
import re
from collections.abc import MutableMapping
from pathlib import Path

#: secrets 根目录覆盖变量（显式设置时必须是存在的目录）
SECRETS_DIR_ENV = "QAP_SECRETS_DIR"

_ENV_NAME_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")
_ENV_LINE_RE = re.compile(r"^(?:export\s+)?([^\s=]+)\s*=\s*(.*)$")


class SecretError(RuntimeError):
    """secrets 文件缺失、越界或格式非法（错误信息不含凭据值）。"""


def _strip_comment_and_quotes(raw: str) -> str:
    """解析单行值：支持单/双引号、行尾注释；不做变量展开或命令执行。"""
    value = raw.strip()
    if not value:
        return ""
    if value[0] in ("'", '"'):
        quote = value[0]
        end = value.find(quote, 1)
        if end < 0:
            raise SecretError("unterminated quoted value in secrets file")
        trailing = value[end + 1 :].strip()
        if trailing and not trailing.startswith("#"):
            raise SecretError("unexpected text after quoted value in secrets file")
        return value[1:end]
    # 未加引号：仅把“空白 + #”视为注释，保留值内其它 # 字符。
    comment = re.search(r"\s+#", value)
    if comment:
        value = value[: comment.start()].rstrip()
    return value


def parse_env_text(text: str) -> dict[str, str]:
    """解析 dotenv 风格文本；非法变量名/行给出稳定错误且不泄露值。"""
    values: dict[str, str] = {}
    for line_number, raw_line in enumerate(text.splitlines(), 1):
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        match = _ENV_LINE_RE.match(line)
        if not match:
            raise SecretError(f"invalid secrets file line {line_number}")
        name, raw_value = match.groups()
        if not _ENV_NAME_RE.fullmatch(name):
            raise SecretError(
                f"invalid environment variable name on secrets line {line_number}"
            )
        if "\x00" in raw_value:
            raise SecretError(f"NUL byte on secrets line {line_number}")
        try:
            values[name] = _strip_comment_and_quotes(raw_value)
        except SecretError as exc:
            raise SecretError(f"{exc} (line {line_number})") from None
    return values


def _candidate_roots(start: Path | None) -> list[Path]:
    """返回目录探测起点（去重、保持从近到远顺序）。"""
    roots: list[Path] = []
    for base in (start, Path.cwd(), Path(__file__).resolve()):
        if base is None:
            continue
        resolved = base.expanduser().resolve()
        if resolved not in roots:
            roots.append(resolved)
    return roots


def find_secrets_dir(
    *, start: Path | None = None, environ: MutableMapping[str, str] | None = None
) -> Path | None:
    """定位 secrets 根目录；未找到返回 None，显式路径无效则 fail-fast。"""
    env = os.environ if environ is None else environ
    explicit = env.get(SECRETS_DIR_ENV, "").strip()
    if explicit:
        path = Path(explicit).expanduser().resolve()
        if not path.is_dir():
            raise SecretError(
                f"{SECRETS_DIR_ENV} does not point to an existing directory: {path}"
            )
        return path

    for root in _candidate_roots(start):
        # 仓库/部署布局常见为 <root>/secrets；从当前目录及包位置逐级向上。
        for parent in (root, *root.parents):
            candidate = parent / "secrets"
            if candidate.is_dir():
                return candidate.resolve()
    return None


def load_secrets_environment(
    *,
    start: Path | None = None,
    environ: MutableMapping[str, str] | None = None,
    secret_dir: Path | None = None,
    override: bool = False,
) -> Path | None:
    """加载 secrets 根下全部 ``*.env``；返回实际来源目录（无目录则 None）。

    ``override=False`` 时只在变量缺失时写入，保证运维显式环境优先。
    返回值仅用于启动诊断，不包含任何凭据值。
    """
    env = os.environ if environ is None else environ
    root = secret_dir.resolve() if secret_dir is not None else find_secrets_dir(
        start=start, environ=env
    )
    if root is None:
        return None
    if not root.is_dir():
        raise SecretError(f"secrets directory not found: {root}")

    for env_file in sorted(root.glob("*.env")):
        if not env_file.is_file():
            continue
        try:
            values = parse_env_text(env_file.read_text(encoding="utf-8"))
        except (OSError, UnicodeError) as exc:
            raise SecretError(f"cannot read secrets file {env_file.name}: {exc}") from None
        for name, value in values.items():
            if override or name not in env:
                env[name] = value
    return root


def resolve_secret_file(
    reference: str,
    *,
    secret_dir: Path | None = None,
    environ: MutableMapping[str, str] | None = None,
) -> Path:
    """把相对 secrets 的文件引用解析为安全绝对路径（禁止越界）。"""
    env = os.environ if environ is None else environ
    root = secret_dir.resolve() if secret_dir is not None else find_secrets_dir(environ=env)
    if root is None:
        raise SecretError("secrets directory not found")
    raw = reference.strip()
    if raw.startswith("file:"):
        raw = raw[5:]
    if not raw:
        raise SecretError("empty secret file reference")
    path = Path(raw)
    if path.is_absolute():
        raise SecretError("absolute secret file references are not allowed")
    if ".." in path.parts:
        raise SecretError("secret file reference escapes the secrets directory")
    candidate = (root / path).resolve()
    if root not in candidate.parents and candidate != root:
        raise SecretError("secret file reference escapes the secrets directory")
    if not candidate.is_file():
        raise SecretError(f"secret file not found: {path.as_posix()}")
    return candidate


def read_secret_text(
    reference: str,
    *,
    secret_dir: Path | None = None,
    environ: MutableMapping[str, str] | None = None,
    strip: bool = False,
) -> str:
    """读取 secrets 相对文件；``strip=True`` 用于 token，私钥保留行尾。"""
    path = resolve_secret_file(reference, secret_dir=secret_dir, environ=environ)
    try:
        text = path.read_text(encoding="utf-8")
    except (OSError, UnicodeError) as exc:
        raise SecretError(f"cannot read secret file {path.name}: {exc}") from None
    if strip:
        text = text.strip()
        if not text:
            raise SecretError(f"secret file is empty: {path.name}")
    return text


def secret_from_env(
    name: str,
    *,
    environ: MutableMapping[str, str] | None = None,
) -> str | None:
    """读取单值凭据：``<name>_FILE`` 文件优先，其次同名环境变量。"""
    if not _ENV_NAME_RE.fullmatch(name):
        raise SecretError("invalid environment variable name")
    env = os.environ if environ is None else environ
    file_ref = env.get(f"{name}_FILE", "").strip()
    if file_ref:
        path = Path(file_ref).expanduser()
        if path.is_absolute():
            root = find_secrets_dir(environ=env)
            if root is None:
                raise SecretError("secrets directory not found")
            resolved = path.resolve()
            if root not in resolved.parents:
                raise SecretError(f"{name}_FILE points outside the secrets directory")
            path = resolved
        else:
            path = resolve_secret_file(file_ref, environ=env)
        if not path.is_file():
            raise SecretError(f"{name}_FILE does not point to a file")
        try:
            value = path.read_text(encoding="utf-8").strip()
        except (OSError, UnicodeError) as exc:
            raise SecretError(f"cannot read {name}_FILE: {exc}") from None
        if not value:
            raise SecretError(f"{name}_FILE is empty")
        return value
    value = env.get(name)
    return value.strip() if isinstance(value, str) and value.strip() else None
