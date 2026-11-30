"""SQLite 持久化层测试（v1.9）——重启不丢、租户隔离、接口兼容。

不变量：重启（新建连接）后会话/消息/任务/附件全部可读；消息保序。
负样本：跨租户 get → NotFound；重复 id → ValueError。
可观察行为：list_for_tenant 最新在前；附件字节无损回读。
"""

from __future__ import annotations

import sqlite3

import pytest

from qap.core.ids import IdGenerator
from qap.core.errors import NotFoundError
from qap.domain.attachments import AttachmentRecord
from qap.domain.db import build_sqlite_stores, seed_persistent_ids
from qap.domain.models import Artifact, Conversation, Message, Step, Task


def make_stores(tmp_path):
    return build_sqlite_stores(tmp_path / "test.db")


def make_conversation(cid="c-1", tenant="demo"):
    return Conversation(
        id=cid, title="测试", agent_id="orchestrator",
        tenant_id=tenant, created_at="2026-10-15T00:00:00Z",
    )


def make_message(mid, cid, role="user", content="hello"):
    return Message(
        id=mid, conversation_id=cid, role=role, content=content,
        agent_id="orchestrator", created_at="2026-10-15T00:00:01Z",
    )


def make_task(tid, cid, tenant="demo"):
    return Task(
        id=tid, conversation_id=cid, tenant_id=tenant, name="test",
        status="pending", steps=[], created_at="2026-10-15T00:00:02Z",
    )


class TestPersistence:
    def test_id_generator_resumes_from_persisted_ids(self, tmp_path):
        """重启后各类 id 从 SQLite 历史最大值续号，含嵌套 artifact/step。"""
        stores = make_stores(tmp_path)
        stores["conversations"].add(make_conversation())
        message = make_message("m-9", "c-1")
        message.artifacts = [Artifact(id="a-6", type="custom", payload={})]
        stores["messages"].add(message)
        task = make_task("t-4", "c-1")
        task.steps = [Step(id="s-8", name="步骤", kind="classical")]
        stores["tasks"].add(task)
        stores["attachments"].add(
            AttachmentRecord(
                id="att-3", conversation_id="c-1", tenant_id="demo",
                name="a.txt", mime="text/plain", size=1, kind="text", data=b"x",
            )
        )

        stores2 = build_sqlite_stores(tmp_path / "test.db")
        idgen = IdGenerator()
        seed_persistent_ids(stores2, idgen)

        assert idgen.next("c") == "c-2"
        assert idgen.next("m") == "m-10"
        assert idgen.next("t") == "t-5"
        assert idgen.next("s") == "s-9"
        assert idgen.next("a") == "a-7"
        assert idgen.next("att") == "att-4"

    def test_conversation_survives_restart(self, tmp_path):
        stores = make_stores(tmp_path)
        conv = make_conversation()
        stores["conversations"].add(conv)
        # 模拟重启：新建连接（同一 db 文件）
        stores2 = build_sqlite_stores(tmp_path / "test.db")
        loaded = stores2["conversations"].get("c-1", "demo")
        assert loaded.title == "测试"

    def test_messages_ordered_and_survive(self, tmp_path):
        stores = make_stores(tmp_path)
        conv = make_conversation()
        stores["conversations"].add(conv)
        for i in range(5):
            stores["messages"].add(make_message(f"m-{i}", "c-1", content=f"msg-{i}"))
        stores2 = build_sqlite_stores(tmp_path / "test.db")
        msgs = stores2["messages"].list("c-1")
        assert [m.content for m in msgs] == [f"msg-{i}" for i in range(5)]

    def test_message_update_in_place(self, tmp_path):
        stores = make_stores(tmp_path)
        stores["conversations"].add(make_conversation())
        m = make_message("m-1", "c-1", content="original")
        stores["messages"].add(m)
        m.content = "updated by agent"
        stores["messages"].update(m)
        stores2 = build_sqlite_stores(tmp_path / "test.db")
        assert stores2["messages"].list("c-1")[0].content == "updated by agent"

    def test_task_survives_and_updates(self, tmp_path):
        stores = make_stores(tmp_path)
        stores["conversations"].add(make_conversation())
        task = make_task("t-1", "c-1")
        stores["tasks"].add(task)
        task.status = "succeeded"
        stores["tasks"].update(task)
        stores2 = build_sqlite_stores(tmp_path / "test.db")
        assert stores2["tasks"].get("t-1", "demo").status == "succeeded"

    def test_task_ids_are_scoped_and_start_at_one_per_tenant(self, tmp_path):
        """不同租户可以各有 t-1；下一编号按各自最大 id 推进。"""
        stores = make_stores(tmp_path)
        demo_first = make_task("t-1", "c-1", "demo")
        other_first = make_task("t-1", "c-2", "other")
        demo_first.name = "demo-first"
        other_first.name = "other-first"
        stores["tasks"].add(demo_first)
        stores["tasks"].add(other_first)
        stores["tasks"].add(make_task("t-2", "c-1", "demo"))

        assert stores["tasks"].get("t-1", "demo").name == "demo-first"
        assert stores["tasks"].get("t-1", "other").name == "other-first"
        assert stores["tasks"].next_id("demo") == "t-3"
        assert stores["tasks"].next_id("other") == "t-2"

        restarted = build_sqlite_stores(tmp_path / "test.db")
        assert restarted["tasks"].next_id("demo") == "t-3"
        assert restarted["tasks"].next_id("other") == "t-2"

    def test_legacy_task_table_migrates_to_composite_key(self, tmp_path):
        """旧 id 主键表自动迁移，迁移后不同租户可复用同一 t id。"""
        db = tmp_path / "legacy.db"
        conn = sqlite3.connect(db)
        conn.execute(
            "CREATE TABLE tasks (id TEXT PRIMARY KEY, tenant_id TEXT, data TEXT)"
        )
        legacy = make_task("t-1", "c-1", "demo")
        conn.execute(
            "INSERT INTO tasks VALUES (?,?,?)",
            (legacy.id, legacy.tenant_id, legacy.model_dump_json()),
        )
        conn.commit()
        conn.close()

        stores = build_sqlite_stores(db)
        assert stores["tasks"].get("t-1", "demo").name == "test"
        other = make_task("t-1", "c-2", "other")
        other.name = "other"
        stores["tasks"].add(other)
        assert stores["tasks"].get("t-1", "other").name == "other"

    def test_attachment_bytes_roundtrip(self, tmp_path):
        from qap.domain.attachments import AttachmentMeta, AttachmentRecord

        stores = make_stores(tmp_path)
        stores["conversations"].add(make_conversation())
        data = b"\x89PNG fake image bytes \x00\x01"
        record = AttachmentRecord(
            id="att-1", conversation_id="c-1", tenant_id="demo",
            name="img.png", mime="image/png", size=len(data),
            kind="image", data=data,
        )
        stores["attachments"].add(record)
        stores2 = build_sqlite_stores(tmp_path / "test.db")
        loaded = stores2["attachments"].get("att-1", "demo")
        assert loaded.data == data
        assert loaded.mime == "image/png"


class TestTenantIsolation:
    def test_cross_tenant_not_found(self, tmp_path):
        stores = make_stores(tmp_path)
        stores["conversations"].add(make_conversation(tenant="demo"))
        with pytest.raises(NotFoundError):
            stores["conversations"].get("c-1", "other")

    def test_list_filters_tenant(self, tmp_path):
        stores = make_stores(tmp_path)
        stores["conversations"].add(make_conversation("c-1", "demo"))
        stores["conversations"].add(make_conversation("c-2", "other"))
        assert len(stores["conversations"].list_for_tenant("demo")) == 1

    def test_conversation_delete_cascades_only_owned_conversation(self, tmp_path):
        """删除会话级联消息/任务/附件，但保留同租户其它会话与其它租户数据。"""
        stores = make_stores(tmp_path)
        stores["conversations"].add(make_conversation("c-1", "demo"))
        stores["conversations"].add(make_conversation("c-2", "demo"))
        stores["conversations"].add(make_conversation("c-3", "other"))
        stores["messages"].add(make_message("m-1", "c-1"))
        stores["messages"].add(make_message("m-2", "c-2"))
        stores["tasks"].add(make_task("t-1", "c-1", "demo"))
        stores["tasks"].add(make_task("t-2", "c-2", "demo"))
        stores["tasks"].add(make_task("t-3", "c-3", "other"))
        for att_id, cid, tenant in (
            ("att-1", "c-1", "demo"),
            ("att-2", "c-2", "demo"),
            ("att-3", "c-3", "other"),
        ):
            stores["attachments"].add(
                AttachmentRecord(
                    id=att_id, conversation_id=cid, tenant_id=tenant,
                    name="a.txt", mime="text/plain", size=1, kind="text", data=b"x",
                )
            )

        stores["tasks"].delete_for_conversation("c-1", "demo")
        stores["messages"].delete_for_conversation("c-1")
        stores["attachments"].delete_for_conversation("c-1", "demo")
        stores["conversations"].delete("c-1", "demo")

        with pytest.raises(NotFoundError):
            stores["conversations"].get("c-1", "demo")
        assert stores["messages"].list("c-1") == []
        assert stores["tasks"].list_for_tenant("demo", "c-1") == []
        with pytest.raises(NotFoundError):
            stores["attachments"].get("att-1", "demo")
        assert stores["conversations"].get("c-2", "demo").id == "c-2"
        assert stores["messages"].list("c-2")
        assert stores["tasks"].get("t-2", "demo").id == "t-2"
        assert stores["attachments"].get("att-2", "demo").id == "att-2"
        assert stores["conversations"].get("c-3", "other").id == "c-3"

    def test_conversation_delete_cross_tenant_not_found(self, tmp_path):
        stores = make_stores(tmp_path)
        stores["conversations"].add(make_conversation("c-1", "demo"))
        with pytest.raises(NotFoundError):
            stores["conversations"].delete("c-1", "other")
        assert stores["conversations"].get("c-1", "demo").id == "c-1"


class TestDuplicateRejection:
    def test_duplicate_conversation_idempotent_same_tenant(self, tmp_path):
        """v1.11：同租户同 id 幂等返回（重启后 IdGenerator 重用 id 不再 500）。"""
        stores = make_stores(tmp_path)
        stores["conversations"].add(make_conversation())
        stores["conversations"].add(make_conversation())  # 不应抛异常
        # 确认只有一行
        count = stores["conversations"].list_for_tenant("demo", limit=100)
        assert len(count) == 1

    def test_duplicate_conversation_cross_tenant_still_rejected(self, tmp_path):
        """不同租户的同 id 仍拒绝（租户隔离不允许静默覆盖）。"""
        stores = make_stores(tmp_path)
        stores["conversations"].add(make_conversation(tenant="demo"))
        with pytest.raises(ValueError):
            stores["conversations"].add(make_conversation(tenant="other"))
