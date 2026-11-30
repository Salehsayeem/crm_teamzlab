"""Permission matrix (FR-901) — pure functions, no DB (SRS §3.9).

Spec-silence readings, ledgered as R-P11:
- viewer = read-only across objects, including deal reads;
- member sees only deals they are assigned; owner/admin see all;
- billing, audit reads, member-role changes are owner-only; settings
  writes are owner/admin; invites are owner/admin."""

ROLES = ("owner", "admin", "member", "viewer")

ACTIONS = (
    "contacts.read",
    "contacts.write",
    "deals.read",
    "deals.write",
    "members.invite",
    "members.role",
    "settings.write",
    "billing.manage",
    "audit.read",
    # wave A3: saved views are personal — every role manages its own (02_AppFlow
    # §2 "filters + saved views" lives on both the contacts and pipeline screens)
    "views.manage",
)

MATRIX: dict[str, frozenset[str]] = {
    "owner": frozenset(ACTIONS),
    "admin": frozenset(
        {
            "contacts.read",
            "contacts.write",
            "deals.read",
            "deals.write",
            "members.invite",
            "settings.write",
            "views.manage",
        }
    ),
    "member": frozenset(
        {"contacts.read", "contacts.write", "deals.read", "deals.write", "views.manage"}
    ),
    "viewer": frozenset({"contacts.read", "deals.read", "views.manage"}),
}


def allowed(role: str, action: str) -> bool:
    """Table-driven gate: unknown roles/actions are always denied."""
    if role not in MATRIX or action not in ACTIONS:
        return False
    return action in MATRIX[role]


def can_view_deal(role: str, is_assigned: bool) -> bool:
    # FR-901: deals visible to owner + admins + the assigned rep; viewer reads
    if role in ("owner", "admin", "viewer"):
        return role in MATRIX
    return role == "member" and is_assigned
