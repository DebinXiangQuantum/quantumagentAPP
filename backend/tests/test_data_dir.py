"""用户数据落盘根目录：QAP_DATA_DIR（隐私要求：数据放在应用目录之外）。

背景（用户诉求）：服务器上的用户数据（SQLite 用户表/会话、积分账本、
ChemFlow 运行记录、租户渠道/节点配置）属于**私密存储**，不能落在应用
代码目录（仓库）里，应由部署方指定一个独立目录（例如 ``~/qap-data``）。

规则：
1. 未设置 ``QAP_DATA_DIR`` → 行为不变，落在 ``<base_dir>/data``；
2. 设为绝对路径 → 全部用户数据落该目录；
3. 设为相对路径 → 相对 base_dir；
4. 配置里相对的 ``storage.db_path`` / ``chemflow.output_dir`` 等，在设置了
   数据根目录时改挂到该目录下（保留文件名）。
"""

from __future__ import annotations

from pathlib import Path

import pytest

from qap.core.paths import resolve_data_dir, resolve_under_data_root


@pytest.fixture(autouse=True)
def _clean_env(monkeypatch):
    monkeypatch.delenv("QAP_DATA_DIR", raising=False)
    yield


def test_default_is_base_data(tmp_path):
    assert resolve_data_dir(tmp_path) == tmp_path / "data"


def test_absolute_data_dir(tmp_path, monkeypatch):
    target = tmp_path / "private"
    monkeypatch.setenv("QAP_DATA_DIR", str(target))
    assert resolve_data_dir(tmp_path / "app") == target


def test_relative_data_dir(tmp_path, monkeypatch):
    monkeypatch.setenv("QAP_DATA_DIR", "var/private")
    assert resolve_data_dir(tmp_path) == tmp_path / "var" / "private"


def test_blank_env_falls_back(tmp_path, monkeypatch):
    monkeypatch.setenv("QAP_DATA_DIR", "   ")
    assert resolve_data_dir(tmp_path) == tmp_path / "data"


def test_relative_paths_rebased_under_data_root(tmp_path, monkeypatch):
    data_dir = tmp_path / "private"
    monkeypatch.setenv("QAP_DATA_DIR", str(data_dir))
    root = resolve_data_dir(tmp_path / "app")
    assert resolve_under_data_root("data/qap.db", tmp_path / "app", root) == data_dir / "qap.db"
    assert resolve_under_data_root("data/chemflow", tmp_path / "app", root) == data_dir / "chemflow"
    # 绝对路径原样保留
    assert resolve_under_data_root("/srv/qap/x.json", tmp_path / "app", root) == Path("/srv/qap/x.json")


def test_app_state_puts_db_and_credits_in_data_dir(tmp_path, monkeypatch):
    """组装 AppState 时，SQLite 库与积分账本都落到 QAP_DATA_DIR。"""
    from qap.api.state import build_app_state
    from qap.core.config import StorageConfig
    from tests.test_api_integration import make_test_config

    app_dir = tmp_path / "app"
    app_dir.mkdir()
    monkeypatch.chdir(app_dir)
    data_dir = tmp_path / "private-data"
    monkeypatch.setenv("QAP_DATA_DIR", str(data_dir))

    cfg = make_test_config()
    cfg.storage = StorageConfig(backend="sqlite", db_path="data/qap.db")
    state = build_app_state(cfg)

    assert (data_dir / "qap.db").is_file()
    assert not (app_dir / "data" / "qap.db").exists()
    # 积分账本同样落在私密目录（首次写入时创建；此处校验存储路径）
    assert state.billing._store._path == data_dir / "tenant_credits.json"
