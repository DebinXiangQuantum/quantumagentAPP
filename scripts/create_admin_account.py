#!/usr/bin/env python3
"""创建邮箱管理员账户，并把凭据写入 gitignored 的密码文件。

用法：
    python scripts/create_admin_account.py \
        --email admin@quantumagent.local \
        --output ../secrets/qap-admin-account.txt

要求目标邮箱已列入 ``config.toml [auth].admin_emails``；脚本只把密码散列
写入 SQLite，明文密码仅写入指定文件（默认 0600 权限）。注册/登录均只需
邮箱 + 密码，不做邮箱验证码校验。
"""

from __future__ import annotations

import argparse
import sqlite3
import sys
from datetime import datetime, timezone
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO_ROOT / "backend" / "src"))

from qap.auth.service import AuthService  # noqa: E402
from qap.auth.store import SqliteAuthStore  # noqa: E402
from qap.core.config import load_config_with_sources  # noqa: E402
from qap.core.secrets import load_secrets_environment  # noqa: E402
from qap.tenancy.service import TenantService  # noqa: E402


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="创建 QuantumAgentApp 邮箱管理员账户")
    parser.add_argument("--email", required=True, help="管理员邮箱（需在 [auth].admin_emails）")
    parser.add_argument("--display-name", default="管理员", help="显示名称")
    parser.add_argument(
        "--password",
        default=None,
        help="指定密码（默认随机生成；用于与服务端已有凭据保持一致）",
    )
    parser.add_argument(
        "--output",
        type=Path,
        default=REPO_ROOT.parent / "secrets" / "qap-admin-account.txt",
        help="凭据文件输出路径（默认 ../secrets/qap-admin-account.txt）",
    )
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    load_secrets_environment(start=REPO_ROOT)
    loaded = load_config_with_sources(REPO_ROOT / "config.toml")
    config = loaded.config
    email = args.email.strip().casefold()
    if email not in {item.casefold() for item in config.auth.admin_emails}:
        print(
            f"ERROR: {email!r} 不在 config.toml [auth].admin_emails 中；"
            "请先加入管理员白名单。",
            file=sys.stderr,
        )
        return 2
    if config.storage.backend != "sqlite":
        print("ERROR: 管理员账户脚本要求 storage.backend = sqlite", file=sys.stderr)
        return 2

    db_path = Path(config.storage.db_path)
    if not db_path.is_absolute():
        db_path = REPO_ROOT / db_path
    db_path.parent.mkdir(parents=True, exist_ok=True)

    import secrets as pysecrets

    password = args.password or pysecrets.token_urlsafe(18)
    conn = sqlite3.connect(db_path)
    try:
        tenants = TenantService(config.tenancy)
        template = next(
            t for t in config.tenancy.tenants if t.id == config.tenancy.default_tenant
        )
        auth = AuthService(
            SqliteAuthStore(conn),
            tenants,
            template,
            admin_emails=frozenset(config.auth.admin_emails),
        )
        if auth.identifier_exists(email):
            print(f"ERROR: 账户 {email!r} 已存在，未覆盖密码。", file=sys.stderr)
            return 3
        auth.register(email, password, args.display_name)
    finally:
        conn.close()

    args.output.parent.mkdir(parents=True, exist_ok=True)
    created = datetime.now(timezone.utc).isoformat(timespec="seconds")
    args.output.write_text(
        "QuantumAgentApp 管理员账户\n"
        f"邮箱: {email}\n"
        f"密码: {password}\n"
        "角色: admin\n"
        f"创建时间: {created}\n"
        f"数据库: {db_path}\n"
        "登录方式: 邮箱 + 密码（无需邮箱验证码）\n"
        "说明: 注册与登录均只需邮箱+密码，不做邮件验证码校验。\n",
        encoding="utf-8",
    )
    args.output.chmod(0o600)
    print(f"ADMIN_CREATED email={email} password_file={args.output}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
