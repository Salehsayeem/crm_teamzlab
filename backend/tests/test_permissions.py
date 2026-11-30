"""P1.7 permission matrix (FR-901) — pure, table-driven, local."""

import pytest

from app.core.permissions import MATRIX, ROLES, allowed, can_view_deal

CASES = [
    # (role, action, expected)
    ("owner", "contacts.read", True),
    ("owner", "contacts.write", True),
    ("owner", "deals.write", True),
    ("owner", "members.invite", True),
    ("owner", "members.role", True),
    ("owner", "billing.manage", True),
    ("owner", "audit.read", True),
    ("owner", "settings.write", True),
    ("admin", "contacts.read", True),
    ("admin", "contacts.write", True),
    ("admin", "deals.write", True),
    ("admin", "members.invite", True),
    ("admin", "members.role", False),
    ("admin", "billing.manage", False),
    ("admin", "audit.read", False),
    ("admin", "settings.write", True),
    ("member", "contacts.read", True),
    ("member", "contacts.write", True),
    ("member", "deals.write", True),
    ("member", "members.invite", False),
    ("member", "members.role", False),
    ("member", "billing.manage", False),
    ("member", "audit.read", False),
    ("member", "settings.write", False),
    ("viewer", "contacts.read", True),
    ("viewer", "deals.read", True),
    ("viewer", "contacts.write", False),
    ("viewer", "deals.write", False),
    ("viewer", "members.invite", False),
    ("viewer", "billing.manage", False),
    # wave A3: saved views are personal — every role manages its own
    ("owner", "views.manage", True),
    ("admin", "views.manage", True),
    ("member", "views.manage", True),
    ("viewer", "views.manage", True),
]


@pytest.mark.parametrize(("role", "action", "expected"), CASES)
def test_allowed(role: str, action: str, expected: bool) -> None:
    assert allowed(role, action) is expected


def test_unknown_role_denied_everything():
    assert allowed("intern", "contacts.read") is False


def test_unknown_action_denied_everything():
    assert allowed("owner", "contacts.teleport") is False


def test_deal_visibility():
    # FR-901: deals visible to owner + admins + assigned rep (viewer reads)
    assert can_view_deal("owner", is_assigned=False)
    assert can_view_deal("admin", is_assigned=False)
    assert can_view_deal("member", is_assigned=True)
    assert not can_view_deal("member", is_assigned=False)
    assert can_view_deal("viewer", is_assigned=False)


def test_matrix_covers_all_roles():
    assert set(ROLES) == {"owner", "admin", "member", "viewer"}
    for role in ROLES:
        assert role in MATRIX
