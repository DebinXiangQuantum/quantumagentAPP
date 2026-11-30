"""统一 secrets 文件加载边界测试。

安全不变量：凭据只从 secrets 目录中的文件读取；显式进程环境优先；
解析/路径错误 fail-fast；任何错误信息都不包含凭据值。
"""

from __future__ import annotations

import os
from pathlib import Path

import pytest

from qap.core.secrets import (
    SecretError,
    find_secrets_dir,
    load_secrets_environment,
    parse_env_text,
    read_secret_text,
    resolve_secret_file,
    secret_from_env,
)


def test_node_worker_app_loads_secrets_before_creation(monkeypatch) -> None:
    """uvicorn 访问 worker ``app`` 时先加载 secrets，再创建执行器。"""
    import qap.compute.node_worker as node_worker

    calls: list[str] = []
    monkeypatch.setattr(
        node_worker, "load_secrets_environment", lambda: calls.append("secrets")
    )
    monkeypatch.setattr(node_worker, "secret_from_env", lambda _name: None)
    monkeypatch.setattr(
        node_worker,
        "create_worker_app",
        lambda **_kwargs: calls.append("create") or object(),
    )

    assert node_worker.app is not None
    assert calls == ["secrets", "create"]


class TestParseEnvText:
    def test_comments_quotes_and_export(self) -> None:
        values = parse_env_text(
            "# comment\n"
            "export TOKEN='abc=123'\n"
            'USER_NAME="alice"\n'
            "PLAIN=value # trailing comment\n"
            "EMPTY=\n"
        )
        assert values == {
            "TOKEN": "abc=123",
            "USER_NAME": "alice",
            "PLAIN": "value",
            "EMPTY": "",
        }

    def test_invalid_name_fails_without_echoing_value(self) -> None:
        with pytest.raises(SecretError) as exc:
            parse_env_text("BAD-NAME=do-not-print-this")
        assert "do-not-print-this" not in str(exc.value)

    def test_malformed_line_fails(self) -> None:
        with pytest.raises(SecretError, match="line 1"):
            parse_env_text("NO_EQUALS_SIGN")


class TestLoadEnvironment:
    def test_loads_only_env_files_and_preserves_existing(
        self, tmp_path: Path
    ) -> None:
        secrets_dir = tmp_path / "secrets"
        secrets_dir.mkdir()
        (secrets_dir / "a.env").write_text("FROM_FILE=file-value\nKEEP=file-value\n")
        (secrets_dir / "ignored.txt").write_text("SHOULD_NOT_LOAD=1\n")
        env = {"KEEP": "explicit-value"}

        found = load_secrets_environment(
            start=tmp_path, environ=env, secret_dir=secrets_dir
        )

        assert found == secrets_dir.resolve()
        assert env["FROM_FILE"] == "file-value"
        assert env["KEEP"] == "explicit-value"
        assert "SHOULD_NOT_LOAD" not in env

    def test_explicit_directory_wins(self, tmp_path: Path) -> None:
        chosen = tmp_path / "chosen"
        chosen.mkdir()
        (tmp_path / "secrets").mkdir()
        env = {"QAP_SECRETS_DIR": str(chosen)}
        assert find_secrets_dir(start=tmp_path, environ=env) == chosen.resolve()

    def test_missing_explicit_directory_fails(self, tmp_path: Path) -> None:
        env = {"QAP_SECRETS_DIR": str(tmp_path / "missing")}
        with pytest.raises(SecretError, match="QAP_SECRETS_DIR"):
            find_secrets_dir(start=tmp_path, environ=env)


class TestSecretFiles:
    def test_relative_file_is_confined_to_secrets_dir(self, tmp_path: Path) -> None:
        secrets_dir = tmp_path / "secrets"
        secrets_dir.mkdir()
        (secrets_dir / "node.token").write_text("token-value\n")

        assert read_secret_text(
            "node.token", secret_dir=secrets_dir, strip=True
        ) == "token-value"
        with pytest.raises(SecretError, match="escapes"):
            resolve_secret_file("../outside", secret_dir=secrets_dir)
        with pytest.raises(SecretError, match="absolute"):
            resolve_secret_file("/etc/passwd", secret_dir=secrets_dir)

    def test_file_reference_wins_over_inline_environment(
        self, tmp_path: Path
    ) -> None:
        root = tmp_path / "secrets"
        root.mkdir()
        secret_file = root / "token"
        secret_file.write_text("from-file\n")
        env = {
            "QAP_SECRETS_DIR": str(root),
            "QAP_TEST_TOKEN": "from-env",
            "QAP_TEST_TOKEN_FILE": str(secret_file),
        }
        assert secret_from_env("QAP_TEST_TOKEN", environ=env) == "from-file"

    def test_empty_file_reference_fails(self, tmp_path: Path) -> None:
        root = tmp_path / "secrets"
        root.mkdir()
        secret_file = root / "token"
        secret_file.write_text("\n")
        env = {"QAP_SECRETS_DIR": str(root), "QAP_TEST_TOKEN_FILE": str(secret_file)}
        with pytest.raises(SecretError, match="empty"):
            secret_from_env("QAP_TEST_TOKEN", environ=env)

    def test_file_reference_outside_secrets_rejected(self, tmp_path: Path) -> None:
        root = tmp_path / "secrets"
        root.mkdir()
        outside = tmp_path / "outside.token"
        outside.write_text("must-not-be-read\n")
        env = {
            "QAP_SECRETS_DIR": str(root),
            "QAP_TEST_TOKEN_FILE": str(outside),
        }
        with pytest.raises(SecretError, match="outside"):
            secret_from_env("QAP_TEST_TOKEN", environ=env)
