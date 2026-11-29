"""P2.7/P2.8 pipelines + deals logic — transitions, reorder, money, won-hook.

Pure/model-spec/fake-session tests run locally; real-PG round-trips live in
test_deals_api.py and are CI-only (R-P06).
"""

import asyncio
import uuid
from decimal import Decimal
from typing import Any

import pytest
from sqlalchemy import CheckConstraint, Numeric

from app.core.responses import ApiError
from app.models.pipelines import Deal, Pipeline, Stage
from app.services import deals_service
from app.services.deals_service import (
    MAX_STAGES,
    MIN_STAGES,
    DealCreateIn,
    DealPatch,
    check_add_stage,
    check_remove_stage,
    plan_reorder,
    plan_stage_change,
    plan_transition,
    quantize_money,
    sample_pipeline_template,
    validate_stage_count,
)


def _check_names(table: Any) -> set[str]:
    return {c.name for c in table.constraints if isinstance(c, CheckConstraint)}


# --- model spec (05_Schema §2 Phase 2, locked) ------------------------------


def test_deal_value_is_numeric_14_2_not_nullable():
    col = Deal.__table__.c["value"]
    assert isinstance(col.type, Numeric)
    assert col.type.precision == 14
    assert col.type.scale == 2
    assert col.nullable is False


def test_deals_check_constraints():
    names = _check_names(Deal.__table__)  # naming convention expands ck_ prefixes
    assert "ck_deals_deals_status_check" in names  # open/won/lost
    assert "ck_deals_deals_value_check" in names  # value >= 0
    assert "ck_deals_deals_lost_reason_check" in names  # lost -> lost_reason NOT NULL


def test_stages_position_and_probability_checks():
    names = _check_names(Stage.__table__)
    assert "ck_stages_stages_position_check" in names  # 1..15
    assert "ck_stages_stages_probability_check" in names  # 0..100


def test_deals_open_partial_index():
    matches = [
        ix
        for ix in Deal.__table__.indexes
        if {c.name for c in ix.columns} == {"tenant_id", "pipeline_id", "stage_id"}
        and ix.dialect_options["postgresql"]["where"] is not None
    ]
    assert matches, "missing partial index (tenant_id, pipeline_id, stage_id) WHERE status='open'"


def test_tenant_id_leads_every_new_table():
    for table in (Pipeline.__table__, Stage.__table__, Deal.__table__):
        assert table.c["tenant_id"].nullable is False


def test_soft_delete_only_on_deals_of_the_three():
    assert Deal.__table__.c["deleted_at"].nullable is True
    assert "deleted_at" not in Pipeline.__table__.c
    assert "deleted_at" not in Stage.__table__.c
    assert Pipeline.__table__.c["archived_at"].nullable is True


# --- status transitions (table-driven) ---------------------------------------


@pytest.mark.parametrize(
    ("current", "target", "reason", "expect"),
    [
        ("open", "open", None, "noop"),
        ("open", "won", None, "win"),
        ("open", "lost", "price", "lose"),
        ("won", "won", None, "noop"),
        ("lost", "lost", "price", "noop"),
    ],
)
def test_plan_transition_allowed(current: str, target: str, reason: str | None, expect: str):
    assert plan_transition(current, target, reason) == expect


@pytest.mark.parametrize(
    ("current", "target", "reason", "code"),
    [
        ("open", "lost", None, "ERR_LOST_REASON_REQUIRED"),
        ("open", "lost", "   ", "ERR_LOST_REASON_REQUIRED"),
        ("won", "open", None, "ERR_INVALID_TRANSITION"),
        ("lost", "open", None, "ERR_INVALID_TRANSITION"),
        ("won", "lost", "price", "ERR_INVALID_TRANSITION"),
        ("lost", "won", None, "ERR_INVALID_TRANSITION"),
        ("bogus", "open", None, "ERR_VALIDATION"),
    ],
)
def test_plan_transition_rejections(current: str, target: str, reason: str | None, code: str):
    with pytest.raises(ApiError) as exc:
        plan_transition(current, target, reason)
    assert exc.value.code == code


@pytest.mark.parametrize(
    ("status", "cur", "new", "expect"),
    [
        ("open", "a", "a", "noop"),  # duplicate move = idempotent no-op
        ("open", "a", "b", "move"),
        ("won", "a", "a", "noop"),
        ("lost", "a", "a", "noop"),
    ],
)
def test_plan_stage_change(status: str, cur: str, new: str, expect: str):
    assert plan_stage_change(status, cur, new) == expect


@pytest.mark.parametrize(
    ("status", "cur", "new", "code"),
    [("won", "a", "b", "ERR_INVALID_TRANSITION"), ("lost", "a", "b", "ERR_INVALID_TRANSITION")],
)
def test_plan_stage_change_rejects_closed_move(status: str, cur: str, new: str, code: str):
    with pytest.raises(ApiError) as exc:
        plan_stage_change(status, cur, new)
    assert exc.value.code == code


# --- reorder + stage-count guards (FR-301: 3..15) -----------------------------


def test_reorder_positions_compact_one_based():
    ids = [uuid.uuid4() for _ in range(4)]
    pos = plan_reorder(set(ids), list(reversed(ids)))
    assert pos == {sid: i + 1 for i, sid in enumerate(reversed(ids))}


def test_reorder_rejects_unknown_stage():
    ids = [uuid.uuid4() for _ in range(3)]
    with pytest.raises(ApiError) as exc:
        plan_reorder(set(ids), [*ids, uuid.uuid4()])
    assert exc.value.code == "ERR_VALIDATION"


def test_reorder_rejects_missing_stage():
    ids = [uuid.uuid4() for _ in range(3)]
    with pytest.raises(ApiError) as exc:
        plan_reorder(set(ids), ids[:2])
    assert exc.value.code == "ERR_VALIDATION"


def test_reorder_rejects_more_than_15():
    ids = [uuid.uuid4() for _ in range(16)]
    with pytest.raises(ApiError) as exc:
        plan_reorder(set(ids[:15]), ids)
    assert exc.value.code == "ERR_VALIDATION"


@pytest.mark.parametrize(("n", "okp"), [(3, True), (8, True), (15, True), (2, False), (16, False)])
def test_validate_stage_count_bounds(n: int, okp: bool):
    if okp:
        validate_stage_count(n)
    else:
        with pytest.raises(ApiError) as exc:
            validate_stage_count(n)
        assert exc.value.code == "ERR_VALIDATION"


def test_add_stage_caps_at_15():
    check_add_stage(14)
    with pytest.raises(ApiError) as exc:
        check_add_stage(15)
    assert exc.value.code == "ERR_STAGE_LIMIT"


def test_remove_stage_floors_at_3():
    check_remove_stage(4)
    with pytest.raises(ApiError) as exc:
        check_remove_stage(3)
    assert exc.value.code == "ERR_MIN_STAGES"


def test_stage_bounds_constants_match_fr301():
    assert MIN_STAGES == 3
    assert MAX_STAGES == 15


# --- sample pipeline template (onboarding, FR-301) ----------------------------


def test_sample_pipeline_template_shape():
    tpl = sample_pipeline_template()
    names = [s["name"] for s in tpl["stages"]]
    assert MIN_STAGES <= len(names) <= MAX_STAGES
    assert len(set(names)) == len(names) and all(names)
    probs = [s["probability"] for s in tpl["stages"]]
    assert all(0 <= p <= 100 for p in probs)
    assert probs == sorted(probs)


# --- money (NUMERIC/Decimal only, never float) --------------------------------


def test_quantize_money_rejects_float():
    with pytest.raises(TypeError):
        quantize_money(12.5)  # type: ignore[arg-type]


@pytest.mark.parametrize(
    ("raw", "want"),
    [
        ("1000", "1000.00"),
        ("0", "0.00"),
        ("12.5", "12.50"),
        ("99999999999999.9", "99999999999999.90"),
    ],
)
def test_quantize_money_table(raw: str, want: str):
    assert str(quantize_money(Decimal(raw))) == want


# --- won-hook contract: module var, dues domain registers later (P2.12) -------


def test_on_deal_won_defaults_to_none():
    assert deals_service.on_deal_won is None


# --- update_deal / create_deal against a fake session -------------------------


class FakeSession:
    def __init__(
        self,
        deal: Deal | None = None,
        stages: dict[Any, Stage] | None = None,
        pipeline: Pipeline | None = None,
    ):
        self.deal = deal
        self.stages = stages or {}
        self.pipeline = pipeline
        self.added: Any = None
        self.flushes = 0

    async def get(self, model: Any, ident: Any) -> Any:
        if model is Deal and self.deal is not None and ident == self.deal.id:
            return self.deal
        if model is Pipeline:
            return self.pipeline if ident == self.pipeline.id else None
        return self.stages.get(ident)

    def add(self, obj: Any) -> None:
        self.added = obj

    async def flush(self) -> None:
        self.flushes += 1


TID = uuid.uuid4()
SUB = uuid.uuid4()


def _deal(status: str = "open") -> Deal:
    d = Deal(
        id=uuid.uuid4(),
        tenant_id=TID,
        title="D",
        value=Decimal("500.00"),
        pipeline_id=uuid.uuid4(),
        stage_id=uuid.uuid4(),
        status=status,
        owner_id=SUB,
        created_by=SUB,
    )
    return d


def _stage_for(deal: Deal, stage_id: uuid.UUID) -> Stage:
    return Stage(
        id=stage_id,
        tenant_id=deal.tenant_id,
        pipeline_id=deal.pipeline_id,
        name="S",
        position=2,
        probability=50,
    )


@pytest.fixture()
def hook_calls(monkeypatch: pytest.MonkeyPatch) -> list[dict[str, Any]]:
    calls: list[dict[str, Any]] = []

    async def spy(payload: dict[str, Any]) -> None:
        calls.append(payload)

    monkeypatch.setattr(deals_service, "on_deal_won", spy)
    return calls


def _run(coro: Any) -> Any:
    return asyncio.run(coro)


def _patch(deal: Deal, sess: FakeSession, role: str = "owner", **kw: Any) -> Any:
    """update_deal as owner (or role) on this deal with a DealPatch(**kw)."""
    return _run(deals_service.update_deal(sess, TID, role, SUB, deal.id, DealPatch(**kw)))


def test_duplicate_stage_move_is_idempotent_noop():
    deal = _deal()
    sess = FakeSession(deal)
    res = _patch(deal, sess, stage_id=deal.stage_id)
    assert res["stage_id"] == str(deal.stage_id)
    assert deal.closed_at is None
    assert sess.flushes == 1


def test_won_sets_closed_at_and_fires_hook_once(hook_calls):
    deal = _deal()
    sess = FakeSession(deal)
    res = _patch(deal, sess, status="won")
    assert res["status"] == "won"
    assert deal.closed_at is not None
    assert len(hook_calls) == 1
    assert hook_calls[0]["deal_id"] == str(deal.id)
    assert hook_calls[0]["value"] == "500.00"
    assert hook_calls[0]["tenant_id"] == str(TID)


def test_repeat_won_does_not_refire_hook(hook_calls):
    deal = _deal()
    sess = FakeSession(deal)
    _patch(deal, sess, status="won")
    closed = deal.closed_at
    _patch(deal, sess, status="won")
    assert len(hook_calls) == 1
    assert deal.closed_at == closed


def test_move_and_won_in_one_patch(hook_calls):
    deal = _deal()
    target = uuid.uuid4()
    sess = FakeSession(deal, {target: _stage_for(deal, target)})
    res = _run(
        deals_service.update_deal(
            sess, TID, "owner", SUB, deal.id, DealPatch(stage_id=target, status="won")
        )
    )
    assert res["stage_id"] == str(target)
    assert deal.status == "won"
    assert len(hook_calls) == 1


def test_duplicate_move_on_won_deal_is_noop(hook_calls):
    deal = _deal(status="won")
    deal.closed_at = None
    sess = FakeSession(deal)
    _patch(deal, sess, stage_id=deal.stage_id)
    assert len(hook_calls) == 0
    assert deal.closed_at is None


def test_lost_requires_reason():
    deal = _deal()
    sess = FakeSession(deal)
    with pytest.raises(ApiError) as exc:
        _patch(deal, sess, status="lost")
    assert exc.value.code == "ERR_LOST_REASON_REQUIRED"


def test_lost_with_reason_sets_closed_at(hook_calls):
    deal = _deal()
    sess = FakeSession(deal)
    res = _run(
        deals_service.update_deal(
            sess, TID, "owner", SUB, deal.id, DealPatch(status="lost", lost_reason="price")
        )
    )
    assert res["status"] == "lost" and res["lost_reason"] == "price"
    assert deal.closed_at is not None
    assert hook_calls == []


def test_closed_deal_cannot_move_stage():
    deal = _deal(status="won")
    target = uuid.uuid4()
    sess = FakeSession(deal, {target: _stage_for(deal, target)})
    with pytest.raises(ApiError) as exc:
        _patch(deal, sess, stage_id=target)
    assert exc.value.code == "ERR_INVALID_TRANSITION"


def test_cannot_reopen_closed_deal():
    deal = _deal(status="lost")
    deal.lost_reason = "price"
    sess = FakeSession(deal)
    with pytest.raises(ApiError) as exc:
        _patch(deal, sess, status="open")
    assert exc.value.code == "ERR_INVALID_TRANSITION"


def test_stage_mismatch_rejected():
    deal = _deal()
    foreign = uuid.uuid4()  # stage of another pipeline — fake has no such stage
    sess = FakeSession(deal, {})
    with pytest.raises(ApiError) as exc:
        _patch(deal, sess, stage_id=foreign)
    assert exc.value.code == "ERR_STAGE_MISMATCH"


def test_member_cannot_update_someone_elses_deal():
    deal = _deal()
    sess = FakeSession(deal)
    stranger = uuid.uuid4()
    with pytest.raises(ApiError) as exc:
        _run(
            deals_service.update_deal(
                sess, TID, "member", stranger, deal.id, DealPatch(title="X")
            )
        )
    assert exc.value.code == "ERR_FORBIDDEN"


def test_cross_tenant_deal_is_404():
    deal = _deal()
    sess = FakeSession(deal)
    other = uuid.uuid4()
    with pytest.raises(ApiError) as exc:
        _run(deals_service.update_deal(sess, other, "owner", SUB, deal.id, DealPatch(title="X")))
    assert exc.value.code == "ERR_NOT_FOUND"


def test_update_quantizes_value_on_write():
    deal = _deal()
    sess = FakeSession(deal)
    res = _patch(deal, sess, value=Decimal("9.5"))
    assert res["value"] == "9.50"
    assert isinstance(deal.value, Decimal)


def test_member_create_deal_forced_to_self():
    pipeline = Pipeline(id=uuid.uuid4(), tenant_id=TID, name="P", position=0)
    stage = _stage_for(_deal(), uuid.uuid4())
    stage.pipeline_id = pipeline.id
    stage.tenant_id = TID
    sess = FakeSession(stages={stage.id: stage}, pipeline=pipeline)
    body = DealCreateIn(
        title="N",
        owner_id=uuid.uuid4(),  # member tries to assign someone else
        pipeline_id=pipeline.id,
        stage_id=stage.id,
    )
    res = _run(deals_service.create_deal(sess, TID, SUB, "member", body))
    assert res["owner_id"] == str(SUB)
    assert res["status"] == "open"
    assert res["value"] == "0.00"


def test_owner_create_deal_quantized_and_staged():
    pipeline = Pipeline(id=uuid.uuid4(), tenant_id=TID, name="P", position=0)
    stage = _stage_for(_deal(), uuid.uuid4())
    stage.pipeline_id = pipeline.id
    stage.tenant_id = TID
    sess = FakeSession(stages={stage.id: stage}, pipeline=pipeline)
    body = DealCreateIn(
        title="Big", value=Decimal("1500.5"), pipeline_id=pipeline.id, stage_id=stage.id
    )
    res = _run(deals_service.create_deal(sess, TID, SUB, "owner", body))
    assert res["value"] == "1500.50"
    assert sess.added is not None
    assert sess.added.status == "open" and sess.added.closed_at is None


def test_create_deal_stage_mismatch_rejected():
    pipeline = Pipeline(id=uuid.uuid4(), tenant_id=TID, name="P", position=0)
    stage = _stage_for(_deal(), uuid.uuid4())  # stage of a different pipeline
    sess = FakeSession(stages={stage.id: stage}, pipeline=pipeline)
    body = DealCreateIn(title="N", pipeline_id=pipeline.id, stage_id=stage.id)
    with pytest.raises(ApiError) as exc:
        _run(deals_service.create_deal(sess, TID, SUB, "owner", body))
    assert exc.value.code == "ERR_STAGE_MISMATCH"


def test_deal_contact_fk_targets_contacts():
    """R-critical-1: deals.contact_id must FK contacts (05_Schema §2)."""
    from app.models import Deal

    targets = {
        fk.column.table.name for fk in Deal.__table__.c.contact_id.foreign_keys
    }
    assert targets == {"contacts"}
