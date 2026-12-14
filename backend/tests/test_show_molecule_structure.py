"""show_molecule_structure 工具：任意分子/蛋白都能出「分子结构卡片」。"""

from __future__ import annotations

import asyncio
import json
from types import SimpleNamespace

from qap.agents import protein_db
from qap.agents.tools import PlatformTools, ToolContext, extract_qcl_molecule
from qap.core.ids import IdGenerator

_FAKE_PDB = """HEADER    PROTEIN
TITLE     FAKE TEST PROTEIN
ATOM      1  N   ALA A   1       0.000   0.000   0.000  1.00 20.00           N
ATOM      2  CA  ALA A   1       1.450   0.000   0.000  1.00 20.00           C
ATOM      3  C   ALA A   1       2.000   1.400   0.000  1.00 20.00           C
HETATM    4  O   HOH A 101       5.000   5.000   5.000  1.00 20.00           O
TER
END
"""


class _FakeNative:
    def __init__(self, geo=None):
        self.calls = []
        self.geo = geo

    async def geometry(self, **kwargs):
        self.calls.append(kwargs)
        return self.geo or {"ok": False, "error": "no geometry"}


def _tools(native=None):
    dummy = SimpleNamespace()
    return PlatformTools(IdGenerator(), dummy, dummy, dummy, lambda: [], native=native)


def _ctx():
    return ToolContext(conversation_id="c1", tenant_id="demo", agent_id="orchestrator",
                       message_id="m1", run_key="r1")


def _call(tools, args, ctx=None):
    ctx = ctx or _ctx()
    out = asyncio.run(tools.execute(ctx, "show_molecule_structure", json.dumps(args)))
    return json.loads(out), ctx


def test_preset_name_makes_molecule_card():
    out, ctx = _call(_tools(), {"molecule": "水"})
    assert out["ok"] is True and out["kind"] == "molecule"
    cards = [a for a in ctx.pending_artifacts if a.type == "molecule"]
    assert len(cards) == 1
    payload = cards[0].payload
    assert payload["format"] == "xyz"
    assert "O 0 0 0" in payload["content"]


def test_smiles_goes_through_native_geometry():
    geo = {"ok": True, "atoms": "C 0 0 0; C 0 0 1.5; O 0 0 2.9",
           "formula": "C2H6O", "name": "ethanol", "charge": 0,
           "n_atoms": 9, "source": "SMILES → RDKit ETKDG"}
    native = _FakeNative(geo=geo)
    out, ctx = _call(_tools(native), {"molecule": "CCO"})
    assert out["ok"] is True and out["formula"] == "C2H6O"
    assert any(c.get("name") == "CCO" for c in native.calls)
    assert any(a.type == "molecule" for a in ctx.pending_artifacts)


def test_unknown_molecule_is_a_structured_error():
    out, ctx = _call(_tools(_FakeNative()), {"molecule": "不存在的分子xyz"})
    assert out["error"] == "validation_failed"
    assert ctx.pending_artifacts == []


def test_protein_alias_fetches_pdb_and_makes_protein_card(monkeypatch):
    seen = {}

    async def fake_fetch(pdb_id):
        seen["pdb_id"] = pdb_id
        return _FAKE_PDB

    monkeypatch.setattr(protein_db, "fetch_pdb", fake_fetch)
    out, ctx = _call(_tools(), {"molecule": "蛋白质"})
    assert out["ok"] is True and out["kind"] == "protein"
    assert out["pdb_id"] == "1UBQ" and seen["pdb_id"] == "1UBQ"
    cards = [a for a in ctx.pending_artifacts if a.type == "molecule"]
    assert len(cards) == 1
    payload = cards[0].payload
    assert payload["format"] == "pdb"
    assert payload["protein"]["pdb_id"] == "1UBQ"
    assert payload["protein"]["atoms"] == 3  # HOH 被滤掉
    assert payload["protein"]["residues"] == 1
    assert payload["protein"]["chains"] == ["A"]
    assert "HOH" not in payload["content"]


def test_pdb_id_query_is_recognized(monkeypatch):
    async def fake_fetch(pdb_id):
        return _FAKE_PDB

    monkeypatch.setattr(protein_db, "fetch_pdb", fake_fetch)
    out, _ctx_ = _call(_tools(), {"molecule": "pdb:1HHO"})
    assert out["ok"] is True and out["pdb_id"] == "1HHO"


def test_protein_download_failure_is_honest(monkeypatch):
    async def boom(pdb_id):
        raise RuntimeError("RCSB 返回 HTTP 404")

    monkeypatch.setattr(protein_db, "fetch_pdb", boom)
    out, ctx = _call(_tools(), {"molecule": "血红蛋白"})
    assert out["error"] == "validation_failed"
    assert "404" in out["message"]
    assert ctx.pending_artifacts == []


def test_extract_qcl_molecule():
    atoms, basis = extract_qcl_molecule('m = qcl.Molecule("H 0 0 0; H 0 0 0.74", "sto-3g")')
    assert atoms == "H 0 0 0; H 0 0 0.74" and basis == "sto-3g"
    # f-string 插值坐标不可静态确定 → 不出结构卡片
    assert extract_qcl_molecule('m = qcl.Molecule(f"N 0 0 0; N 0 0 {d}", "sto-3g")') == ("", "")
