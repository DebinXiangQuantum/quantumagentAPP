"""认证数据存储：用户与会话（内存 / SQLite 双实现）。

密码只保存 PBKDF2-HMAC-SHA256 派生值与随机盐；会话令牌只保存 SHA-256
摘要。数据库泄露时不能直接还原用户密码或有效登录令牌。
"""

from __future__ import annotations

import sqlite3
import threading
from dataclasses import dataclass
from typing import Protocol


@dataclass(frozen=True)
class StoredUser:
    """认证所需的用户行（不含明文密码或令牌）。"""

    id: str
    username: str
    username_key: str
    display_name: str
    password_hash: str
    password_salt: str
    password_iterations: int
    tenant_id: str
    created_at: str


@dataclass(frozen=True)
class StoredSession:
    """会话行：token_hash 为随机令牌的单向摘要。"""

    token_hash: str
    user_id: str
    expires_at: str
    created_at: str


class AuthStore(Protocol):
    """认证存储协议（AuthService 只依赖这些最小操作）。"""

    def add_user(self, user: StoredUser) -> None: ...

    def get_user_by_key(self, username_key: str) -> StoredUser | None: ...

    def get_user_by_id(self, user_id: str) -> StoredUser | None: ...

    def add_session(self, session: StoredSession) -> None: ...

    def get_session(self, token_hash: str) -> StoredSession | None: ...

    def delete_session(self, token_hash: str) -> None: ...


class MemoryAuthStore:
    """进程内认证存储（开发/测试；重启后需要重新注册）。"""

    def __init__(self) -> None:
        self._users_by_key: dict[str, StoredUser] = {}
        self._users_by_id: dict[str, StoredUser] = {}
        self._sessions: dict[str, StoredSession] = {}

    def add_user(self, user: StoredUser) -> None:
        """添加用户；用户名键重复抛 ValueError（由服务层转 409）。"""
        if user.username_key in self._users_by_key or user.id in self._users_by_id:
            raise ValueError(f"duplicate user {user.username!r}")
        self._users_by_key[user.username_key] = user
        self._users_by_id[user.id] = user

    def get_user_by_key(self, username_key: str) -> StoredUser | None:
        return self._users_by_key.get(username_key)

    def get_user_by_id(self, user_id: str) -> StoredUser | None:
        return self._users_by_id.get(user_id)

    def add_session(self, session: StoredSession) -> None:
        self._sessions[session.token_hash] = session

    def get_session(self, token_hash: str) -> StoredSession | None:
        return self._sessions.get(token_hash)

    def delete_session(self, token_hash: str) -> None:
        self._sessions.pop(token_hash, None)


_SCHEMA = """
CREATE TABLE IF NOT EXISTS auth_users (
    id TEXT PRIMARY KEY,
    username_key TEXT NOT NULL UNIQUE,
    username TEXT NOT NULL,
    display_name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    password_salt TEXT NOT NULL,
    password_iterations INTEGER NOT NULL,
    tenant_id TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS auth_sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_auth_session_user ON auth_sessions(user_id);
"""


class SqliteAuthStore:
    """SQLite 认证存储（与业务 Store 共用连接，WAL 模式）。"""

    def __init__(self, conn: sqlite3.Connection) -> None:
        self._conn = conn
        self._lock = threading.Lock()
        self._conn.executescript(_SCHEMA)

    def add_user(self, user: StoredUser) -> None:
        """插入用户；用户名冲突保持 ValueError 语义供服务层映射。"""
        with self._lock:
            try:
                self._conn.execute(
                    "INSERT INTO auth_users VALUES (?,?,?,?,?,?,?,?,?)",
                    (
                        user.id, user.username_key, user.username, user.display_name,
                        user.password_hash, user.password_salt, user.password_iterations,
                        user.tenant_id, user.created_at,
                    ),
                )
                self._conn.commit()
            except sqlite3.IntegrityError as exc:
                raise ValueError(f"duplicate user {user.username!r}") from exc

    def _row_to_user(self, row: tuple) -> StoredUser:
        """SQLite 行（固定列顺序）→ StoredUser。"""
        return StoredUser(
            id=row[0], username_key=row[1], username=row[2], display_name=row[3],
            password_hash=row[4], password_salt=row[5], password_iterations=int(row[6]),
            tenant_id=row[7], created_at=row[8],
        )

    def get_user_by_key(self, username_key: str) -> StoredUser | None:
        row = self._conn.execute(
            "SELECT id, username_key, username, display_name, password_hash, "
            "password_salt, password_iterations, tenant_id, created_at "
            "FROM auth_users WHERE username_key=?",
            (username_key,),
        ).fetchone()
        return self._row_to_user(row) if row else None

    def get_user_by_id(self, user_id: str) -> StoredUser | None:
        row = self._conn.execute(
            "SELECT id, username_key, username, display_name, password_hash, "
            "password_salt, password_iterations, tenant_id, created_at "
            "FROM auth_users WHERE id=?",
            (user_id,),
        ).fetchone()
        return self._row_to_user(row) if row else None

    def add_session(self, session: StoredSession) -> None:
        with self._lock:
            self._conn.execute(
                "INSERT INTO auth_sessions VALUES (?,?,?,?)",
                (session.token_hash, session.user_id, session.expires_at, session.created_at),
            )
            self._conn.commit()

    def get_session(self, token_hash: str) -> StoredSession | None:
        row = self._conn.execute(
            "SELECT token_hash, user_id, expires_at, created_at "
            "FROM auth_sessions WHERE token_hash=?",
            (token_hash,),
        ).fetchone()
        if row is None:
            return None
        return StoredSession(
            token_hash=row[0], user_id=row[1], expires_at=row[2], created_at=row[3]
        )

    def delete_session(self, token_hash: str) -> None:
        with self._lock:
            self._conn.execute("DELETE FROM auth_sessions WHERE token_hash=?", (token_hash,))
            self._conn.commit()
