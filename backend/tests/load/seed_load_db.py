"""Seed the dedicated `bikri_load` PostgreSQL database for P4.8 k6 load testing.

Density-derived from SRS NFR-02 (per-workspace fleet-realistic slice):
  - 1 workspace (plan='pro', BDT, onboarded)
  - 200 users + memberships: 1 owner, 139 admin, 60 member (70% all-scope / 30% member-scope)
    (100 distinct identities per concurrent k6 scenario so 25->50->100 VUs stay under T5's
    60 req/min/user limit while still testing realistic per-user rate limiting)
  - 5,000 contacts
  - 2 pipelines x 5 stages = 10 stages; 500 deals (350 open, 150 won across month boundary)
  - 1,000 open tasks due today/overdue (5 per user, exercising ix_activities_today)
  - 200 dues accounts + 200 partial payments (NUMERIC(14,2) only)

Usage (from backend/):
  .venv/Scripts/python.exe tests/load/seed_load_db.py
"""

from __future__ import annotations

import json
import os
import sys
import uuid
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path
from urllib.parse import urlparse

BACKEND_DIR = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(BACKEND_DIR))

from sqlalchemy import create_engine, text  # noqa: E402
from sqlalchemy.orm import Session  # noqa: E402

from app.core.security import (  # noqa: E402
    create_access_token,
    hash_refresh_token,
    new_refresh_token,
)
from app.models.activities import Activity  # noqa: E402
from app.models.contacts import Contact  # noqa: E402
from app.models.dues import DuesAccount, Payment  # noqa: E402
from app.models.pipelines import Deal, Pipeline, Stage  # noqa: E402
from app.models.refresh_token import RefreshToken  # noqa: E402
from app.models.user import User  # noqa: E402
from app.models.workspace import UserMembership, Workspace  # noqa: E402


def _assert_load_db(url: str) -> None:
    db_name = urlparse(url).path.lstrip("/")
    if not db_name.endswith("_load"):
        raise SystemExit(
            f"REFUSED: target database {db_name!r} does not end with '_load'"
        )


def main() -> None:
    db_url = os.environ.get("DATABASE_URL", "")
    if not db_url:
        raise SystemExit("DATABASE_URL must be set to the bikri_load admin URL")
    _assert_load_db(db_url)
    if not os.environ.get("JWT_SECRET"):
        raise SystemExit("JWT_SECRET must be set")

    out_path = Path(
        os.environ.get(
            "LOAD_TOKENS_PATH",
            Path(os.environ.get("TEMP", "/tmp")) / "bikri_load_tokens.json",
        )
    )

    engine = create_engine(db_url)
    now = datetime.now(timezone.utc)
    today_date = date.today()
    tid = uuid.uuid4()

    with Session(engine) as session:
        # Clean slate (truncates all app tables except alembic_version)
        session.execute(
            text(
                "TRUNCATE TABLE payments, dues_accounts, activities, deals, stages, "
                "pipelines, contacts, companies, custom_fields, import_row_errors, "
                "import_jobs, saved_views, refresh_tokens, otp_codes, "
                "user_memberships, users, workspaces RESTART IDENTITY CASCADE"
            )
        )
        session.commit()

        ws = Workspace(
            id=tid,
            name="Bikri Load Test Workspace",
            plan="pro",
            currency="BDT",
            locale_default="bn",
            timezone="Asia/Dhaka",
            owner_onboarded=True,
        )
        session.add(ws)
        session.flush()

        # 200 users: 100 for S1 (dashboard), 100 for S2 (today).
        # Each cohort of 100 has 70 owner/admin (all-workspace) and 30 member (R-P11).
        users: list[User] = []
        memberships: list[UserMembership] = []
        refresh_rows: list[RefreshToken] = []
        tokens_payload: list[dict[str, str]] = []

        # Interleave 70% owner/admin + 30% member so any VU slice (25/50/100) keeps 70/30
        all_roles = [
            "owner" if i == 0 else ("member" if i % 10 >= 7 else "admin")
            for i in range(200)
        ]

        for idx, role in enumerate(all_roles):
            uid = uuid.uuid4()
            users.append(
                User(
                    id=uid,
                    phone=f"+8801799{idx + 1:06d}",
                    phone_verified=True,
                    locale="bn",
                    numerals_pref="latin",
                )
            )
            memberships.append(
                UserMembership(
                    id=uuid.uuid4(),
                    tenant_id=tid,
                    user_id=uid,
                    role=role,
                    joined_at=now,
                )
            )
            raw_rt = new_refresh_token()
            fam = uuid.uuid4()
            refresh_rows.append(
                RefreshToken(
                    id=uuid.uuid4(),
                    user_id=uid,
                    token_hash=hash_refresh_token(raw_rt),
                    family_id=fam,
                    expires_at=now + timedelta(days=30),
                )
            )
            jwt_tok = create_access_token(sub=uid, tid=tid, role=role)
            tokens_payload.append(
                {
                    "cohort": "s1" if idx < 100 else "s2",
                    "role": role,
                    "sub": str(uid),
                    "token": jwt_tok,
                    "refresh": raw_rt,
                }
            )

        session.add_all(users)
        session.flush()
        session.add_all(refresh_rows)
        session.flush()

        session.execute(
            text("SELECT set_config('app.tenant_id', :tid, true)"),
            {"tid": str(tid)},
        )
        session.add_all(memberships)
        session.flush()

        owner_id = users[0].id
        member_ids = [users[i].id for i, r in enumerate(all_roles) if r == "member"]

        # 2 pipelines x 5 stages
        pipelines: list[Pipeline] = []
        stages_by_pipe: list[list[Stage]] = []
        probs = [10, 30, 50, 75, 90]
        for p_idx in range(2):
            pid = uuid.uuid4()
            pipelines.append(
                Pipeline(
                    id=pid,
                    tenant_id=tid,
                    name=f"Pipeline {p_idx + 1}",
                    position=p_idx + 1,
                )
            )
            p_stages: list[Stage] = []
            for s_idx, prob in enumerate(probs, start=1):
                p_stages.append(
                    Stage(
                        id=uuid.uuid4(),
                        tenant_id=tid,
                        pipeline_id=pid,
                        name=f"Stage {s_idx}",
                        position=s_idx,
                        probability=prob,
                    )
                )
            stages_by_pipe.append(p_stages)
        session.add_all(pipelines)
        session.add_all([st for group in stages_by_pipe for st in group])
        session.flush()

        # 5,000 contacts
        contacts: list[Contact] = []
        for i in range(5000):
            contacts.append(
                Contact(
                    id=uuid.uuid4(),
                    tenant_id=tid,
                    name=f"Load Contact {i + 1}",
                    primary_phone=f"+8801800{i + 1:06d}",
                    owner_id=member_ids[i % len(member_ids)] if i % 3 == 0 else owner_id,
                    tags=["load", f"batch-{i % 10}"],
                    created_by=owner_id,
                )
            )
        session.add_all(contacts)
        session.flush()

        # 500 deals (350 open, 150 won across month boundary)
        deals: list[Deal] = []
        for i in range(500):
            p_idx = i % 2
            st = stages_by_pipe[p_idx][i % 5]
            is_won = i >= 350
            d_owner = member_ids[i % len(member_ids)] if i % 3 == 0 else owner_id
            deals.append(
                Deal(
                    id=uuid.uuid4(),
                    tenant_id=tid,
                    title=f"Load Deal {i + 1}",
                    value=Decimal(f"{1000 + (i % 50) * 250}.00"),
                    pipeline_id=pipelines[p_idx].id,
                    stage_id=st.id,
                    status="won" if is_won else "open",
                    owner_id=d_owner,
                    contact_id=contacts[i].id,
                    expected_close_at=today_date + timedelta(days=(i % 30)),
                    closed_at=(now - timedelta(days=i % 20)) if is_won else None,
                    created_by=owner_id,
                )
            )
        session.add_all(deals)
        session.flush()

        # 1,000 activities: 5 open tasks per user due today/overdue
        activities: list[Activity] = []
        for i in range(1000):
            assignee = users[i % len(users)].id
            due_offset_hours = -((i % 5) * 6) - 1
            activities.append(
                Activity(
                    id=uuid.uuid4(),
                    tenant_id=tid,
                    type="task",
                    subject=f"Follow up #{i + 1}",
                    status="open",
                    due_at=now + timedelta(hours=due_offset_hours),
                    assignee_id=assignee,
                    contact_id=contacts[i % 5000].id,
                    created_by=owner_id,
                )
            )
        session.add_all(activities)
        session.flush()

        # 200 dues accounts + 200 partial payments (NUMERIC only)
        dues: list[DuesAccount] = []
        payments: list[Payment] = []
        for i in range(200):
            did = uuid.uuid4()
            total = Decimal("10000.00") + Decimal(i * 100)
            dues.append(
                DuesAccount(
                    id=did,
                    tenant_id=tid,
                    contact_id=contacts[i].id,
                    deal_id=deals[350 + (i % 150)].id,
                    title=f"Dues #{i + 1}",
                    total=total,
                    status="open",
                    due_date=today_date - timedelta(days=i % 45),
                    created_by=owner_id,
                )
            )
            payments.append(
                Payment(
                    id=uuid.uuid4(),
                    tenant_id=tid,
                    dues_account_id=did,
                    amount=Decimal("2500.00"),
                    method="bkash" if i % 2 == 0 else "cash",
                    paid_at=today_date - timedelta(days=1),
                    entered_by=owner_id,
                )
            )
        session.add_all(dues)
        session.flush()
        session.add_all(payments)
        session.commit()

    # Refresh planner stats outside transaction
    with engine.connect().execution_options(isolation_level="AUTOCOMMIT") as conn:
        conn.execute(text("ANALYZE"))

    out_path.write_text(json.dumps(tokens_payload), encoding="utf-8")
    print(
        f"Seeded bikri_load tid={tid}: users={len(users)}, contacts={len(contacts)}, "
        f"deals={len(deals)}, activities={len(activities)}, dues={len(dues)}, "
        f"payments={len(payments)}; tokens -> {out_path}"
    )


if __name__ == "__main__":
    main()
