"""draft dues + payments (P2.12): dues_accounts, payments, payments_no_overpay trigger

DRAFT — CONTROLLER-RECHAIN after contacts+deals: down_revision is pinned to
"0002" only so this draft upgrades standalone on its branch. The controller
must rechain it after the contacts and deals migrations. Cross-domain FKs
(contacts.id, deals.id, files.id) are added conditionally (to_regclass) so the
draft is order-safe before and after the rechain.

Revision ID: 0006
Revises: 0002
Create Date: 2026-11-29
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op
from app.db.rls import add_tenant_policy

revision: str = "0006"
down_revision: str | None = "0002"
branch_labels: str | None = None
depends_on: str | None | Sequence[str] = None

TZ = sa.DateTime(timezone=True)


def upgrade() -> None:
    op.create_table(
        "dues_accounts",
        sa.Column("id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.Column("tenant_id", sa.Uuid(), nullable=False),
        sa.Column("contact_id", sa.Uuid(), nullable=False),
        sa.Column("deal_id", sa.Uuid(), nullable=True),
        sa.Column("title", sa.String(200), nullable=False),
        sa.Column("total", sa.Numeric(14, 2), nullable=False),
        sa.Column("status", sa.String(10), nullable=False, server_default="open"),
        sa.Column("due_date", sa.Date(), nullable=True),
        sa.Column("created_by", sa.Uuid(), nullable=False),
        sa.Column("deleted_at", TZ, nullable=True),
        sa.Column("created_at", TZ, server_default=sa.text("now()"), nullable=False),
        sa.Column("updated_at", TZ, server_default=sa.text("now()"), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_dues_accounts")),
        sa.ForeignKeyConstraint(
            ["tenant_id"], ["workspaces.id"], name=op.f("fk_dues_accounts_tenant_id_workspaces")
        ),
        sa.ForeignKeyConstraint(
            ["created_by"], ["users.id"], name=op.f("fk_dues_accounts_created_by_users")
        ),
        sa.CheckConstraint("total > 0", name=op.f("ck_dues_accounts_total_positive")),
        sa.CheckConstraint(
            "status IN ('open', 'settled', 'written_off')",
            name=op.f("ck_dues_accounts_status_check"),
        ),
    )
    op.create_index(
        "ix_dues_accounts_tenant_status_due_date",
        "dues_accounts",
        ["tenant_id", "status", "due_date"],
    )

    op.create_table(
        "payments",
        sa.Column("id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.Column("tenant_id", sa.Uuid(), nullable=False),
        sa.Column("dues_account_id", sa.Uuid(), nullable=False),
        sa.Column("amount", sa.Numeric(14, 2), nullable=False),
        sa.Column("method", sa.String(10), nullable=False),
        sa.Column("paid_at", sa.Date(), nullable=True),
        sa.Column("receipt_file_id", sa.Uuid(), nullable=True),
        sa.Column("note", sa.Text(), nullable=True),
        sa.Column("entered_by", sa.Uuid(), nullable=False),
        sa.Column("created_at", TZ, server_default=sa.text("now()"), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_payments")),
        sa.ForeignKeyConstraint(
            ["tenant_id"], ["workspaces.id"], name=op.f("fk_payments_tenant_id_workspaces")
        ),
        sa.ForeignKeyConstraint(
            ["dues_account_id"],
            ["dues_accounts.id"],
            name=op.f("fk_payments_dues_account_id_dues_accounts"),
        ),
        sa.ForeignKeyConstraint(
            ["entered_by"], ["users.id"], name=op.f("fk_payments_entered_by_users")
        ),
        sa.CheckConstraint("amount > 0", name=op.f("ck_payments_amount_positive")),
        sa.CheckConstraint(
            "method IN ('cash', 'bkash', 'nagad', 'bank', 'other')",
            name=op.f("ck_payments_method_check"),
        ),
    )
    op.create_index(
        "ix_payments_tenant_dues_account", "payments", ["tenant_id", "dues_account_id"]
    )

    # Cross-domain FKs (contacts/deals land in sibling migrations, files in
    # P2.13) — added only when those tables exist so the draft upgrades
    # standalone; after CONTROLLER-RECHAIN they are present and created here.
    op.execute(
        "DO $$ BEGIN"
        " IF to_regclass('contacts') IS NOT NULL THEN"
        "  ALTER TABLE dues_accounts ADD CONSTRAINT fk_dues_accounts_contact_id_contacts"
        "  FOREIGN KEY (contact_id) REFERENCES contacts(id); END IF;"
        " IF to_regclass('deals') IS NOT NULL THEN"
        "  ALTER TABLE dues_accounts ADD CONSTRAINT fk_dues_accounts_deal_id_deals"
        "  FOREIGN KEY (deal_id) REFERENCES deals(id); END IF;"
        " IF to_regclass('files') IS NOT NULL THEN"
        "  ALTER TABLE payments ADD CONSTRAINT fk_payments_receipt_file_id_files"
        "  FOREIGN KEY (receipt_file_id) REFERENCES files(id); END IF;"
        " END $$;"
    )

    op.execute(add_tenant_policy("dues_accounts"))
    op.execute(add_tenant_policy("payments"))

    # Overpayment guard — LOCKED race-safe rule (05_Schema §2, FR-602): lock the
    # dues row first, then sum; two concurrent payers serialize on the row lock
    # and the second one sees the first's committed amount and raises.
    op.execute(
        """
        CREATE OR REPLACE FUNCTION fn_payments_no_overpay() RETURNS trigger AS $fn$
        DECLARE
          v_total numeric(14,2);
        BEGIN
          SELECT total INTO v_total FROM dues_accounts
            WHERE id = NEW.dues_account_id FOR UPDATE;
          IF v_total IS NULL THEN
            RAISE EXCEPTION 'ERR_OVERPAY: dues account % not found', NEW.dues_account_id
              USING ERRCODE = 'P0001';
          END IF;
          IF COALESCE((SELECT SUM(amount) FROM payments
                       WHERE dues_account_id = NEW.dues_account_id), 0) + NEW.amount
             > v_total THEN
            RAISE EXCEPTION 'ERR_OVERPAY: payment % exceeds remaining balance of dues %',
              NEW.amount, NEW.dues_account_id USING ERRCODE = 'P0001';
          END IF;
          RETURN NEW;
        END;
        $fn$ LANGUAGE plpgsql;
        CREATE TRIGGER payments_no_overpay BEFORE INSERT ON payments
        FOR EACH ROW EXECUTE FUNCTION fn_payments_no_overpay();
        """
    )


def downgrade() -> None:
    op.execute("DROP TRIGGER IF EXISTS payments_no_overpay ON payments")
    op.execute("DROP FUNCTION IF EXISTS fn_payments_no_overpay()")
    op.drop_index("ix_payments_tenant_dues_account", table_name="payments")
    op.drop_table("payments")
    op.drop_index("ix_dues_accounts_tenant_status_due_date", table_name="dues_accounts")
    op.drop_table("dues_accounts")
