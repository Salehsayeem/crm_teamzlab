"""files (P2.13): metadata table + tenant policy + deferred file FKs

chained after 0011_audit_logs at the P2.15 merge (controller re-chain).
Table mirrors 05_Schema §2;
size_bytes CHECK caps at 10_485_760 (04_TRD §4.5). payments.receipt_file_id,
import_jobs.error_report_file_id and messages.media_file_id shipped FK-less
pending this table (contacts/dues/0010 comments say so) — the FKs land here.
The tenant policy ships inline: R-P18 — never iterate the mutable
TENANT_TABLES registry from inside a migration.

Revision ID: 0012
Revises: 0011
Create Date: 2026-11-30
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op
from app.db.rls import add_tenant_policy

revision: str = "0012"
down_revision: str | None = "0011"
branch_labels: str | None = None
depends_on: str | None | Sequence[str] = None

TZ = sa.DateTime(timezone=True)


def upgrade() -> None:
    op.create_table(
        "files",
        sa.Column("id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.Column("tenant_id", sa.Uuid(), nullable=False),
        sa.Column("uploader_id", sa.Uuid(), nullable=False),
        sa.Column("kind", sa.String(10), nullable=False),
        sa.Column("mime", sa.String(100), nullable=False),
        sa.Column("size_bytes", sa.BigInteger(), nullable=False),
        sa.Column("storage_key", sa.Text(), nullable=False),
        sa.Column("created_at", TZ, server_default=sa.text("now()"), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_files")),
        sa.ForeignKeyConstraint(
            ["tenant_id"], ["workspaces.id"], name=op.f("fk_files_tenant_id_workspaces")
        ),
        sa.ForeignKeyConstraint(
            ["uploader_id"], ["users.id"], name=op.f("fk_files_uploader_id_users")
        ),
        sa.CheckConstraint(
            "kind IN ('receipt', 'attachment', 'import')", name=op.f("ck_files_kind_check")
        ),
        sa.CheckConstraint("size_bytes <= 10485760", name=op.f("ck_files_size_bytes_check")),
    )
    op.execute(add_tenant_policy("files"))

    # deferred FKs — earlier migrations left these columns FK-less on purpose
    op.create_foreign_key(
        "fk_payments_receipt_file_id_files",
        "payments",
        "files",
        ["receipt_file_id"],
        ["id"],
    )
    op.create_foreign_key(
        "fk_import_jobs_error_report_file_id_files",
        "import_jobs",
        "files",
        ["error_report_file_id"],
        ["id"],
    )
    op.create_foreign_key(
        "fk_messages_media_file_id_files",
        "messages",
        "files",
        ["media_file_id"],
        ["id"],
    )


def downgrade() -> None:
    op.drop_constraint("fk_messages_media_file_id_files", "messages", type_="foreignkey")
    op.drop_constraint(
        "fk_import_jobs_error_report_file_id_files", "import_jobs", type_="foreignkey"
    )
    op.drop_constraint("fk_payments_receipt_file_id_files", "payments", type_="foreignkey")
    op.drop_table("files")
