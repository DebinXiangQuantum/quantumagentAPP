"""用户数据落盘根目录解析。

隐私要求：用户数据（SQLite 用户表/会话、积分账本、ChemFlow 运行记录、
租户私有渠道/节点配置、邮箱验证码 outbox）属于**私密存储**，部署时应当
放在应用代码目录之外（例如 ``~/qap-data``，权限 0700），而不是仓库里的
``data/``。

约定：
- 环境变量 ``QAP_DATA_DIR`` 指定数据根目录（绝对路径，或相对 base_dir）；
- 未设置时保持历史行为：``<base_dir>/data``；
- 配置里写相对路径的落盘项（``storage.db_path``、``chemflow.output_dir``、
  ``auth.email_verification.outbox_dir`` 等）在设置数据根目录后改挂到该目录
  下（只保留最后一段名字，如 ``data/qap.db`` → ``<data_dir>/qap.db``）。
"""

from __future__ import annotations

import os
from pathlib import Path

#: 数据根目录环境变量名（与 QAP_CONFIG 同风格）。
DATA_DIR_ENV = "QAP_DATA_DIR"


def resolve_data_dir(base_dir: Path | str) -> Path:
    """返回用户数据根目录（未设置环境变量时回落 ``<base_dir>/data``）。"""
    base = Path(base_dir)
    raw = os.environ.get(DATA_DIR_ENV, "").strip()
    if not raw:
        return base / "data"
    target = Path(raw).expanduser()
    return target if target.is_absolute() else base / target


def resolve_under_data_root(raw_path: str, base_dir: Path | str, data_dir: Path | str) -> Path:
    """把配置里的落盘路径解析成实际路径。

    绝对路径原样返回；相对路径改挂到 ``data_dir`` 下（只取最后一段名字），
    使 ``data/qap.db`` 在设置 ``QAP_DATA_DIR`` 后变为 ``<data_dir>/qap.db``。
    """
    path = Path(raw_path).expanduser()
    if path.is_absolute():
        return path
    return Path(data_dir) / path.name


__all__ = ["DATA_DIR_ENV", "resolve_data_dir", "resolve_under_data_root"]
