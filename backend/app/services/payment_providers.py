"""Payment providers (P2.16, 04_TRD §3) — one PaymentProvider surface.

Stripe: webhook signature verification is REAL (stripe.Webhook.construct_event,
SDK 11.1.1 per R-P20; secret from settings.stripe_webhook_secret, fail closed).
Checkout is a test-mode stub — no live Stripe keys exist (CONCERN: live card
billing deferred). bKash/Nagad: tokenized-checkout SHAPE stubs (grant/create/
execute), live sandbox gated on merchant onboarding (BRS Phase 0, CONCERN).
Manual: the working fallback — the owner marks the invoice paid in-app (BRS).

Stub checkout URLs live under the .invalid TLD — unresolvable by construction,
so no code path can be mistaken for a live provider call."""

import logging
import uuid
from dataclasses import dataclass
from decimal import Decimal
from typing import Any, Protocol

import stripe

from app.core.config import get_settings
from app.core.responses import ApiError

logger = logging.getLogger("bikri.billing")

TWO_PLACES = Decimal("0.01")


def _wire(amount: str) -> str:
    """Fixed-point wire format — money crosses provider boundaries as a
    string, never as a float (hard rule 2)."""
    return str(Decimal(str(amount)).quantize(TWO_PLACES))


@dataclass(frozen=True)
class CheckoutSession:
    provider: str
    url: str
    external_id: str
    amount: str  # fixed-point wire string — money never crosses as a float


@dataclass(frozen=True)
class ProviderEvent:
    id: str
    type: str
    amount_minor: int | None
    external_id: str | None


class PaymentProvider(Protocol):
    name: str

    def create_checkout(self, *, reference: str, amount: str, plan: str) -> CheckoutSession:
        """Return the hosted-checkout pointer for a pending invoice."""
        ...

    def verify_webhook(self, payload: bytes, signature: str | None) -> ProviderEvent:
        """Verify the provider signature BEFORE any parse (04_TRD §4.4);
        raise ApiError on any failure."""
        ...


class ManualInvoiceProvider:
    """The BRS fallback for first customers: a pending invoice the Owner marks
    paid via the endpoint — no hosted checkout, no webhooks."""

    name = "manual"

    def create_checkout(self, *, reference: str, amount: str, plan: str) -> CheckoutSession:
        return CheckoutSession(
            provider=self.name, url="", external_id=reference, amount=amount
        )

    def verify_webhook(self, payload: bytes, signature: str | None) -> ProviderEvent:
        raise ApiError("ERR_NOT_IMPLEMENTED", "manual invoices have no webhooks", 501)


class StripeProvider:
    """Global card tier — signature verification is real; the checkout call is
    a test-mode stub (NO live keys, CONCERN)."""

    name = "stripe"

    def __init__(self, webhook_secret: str) -> None:
        self._secret = webhook_secret

    def create_checkout(self, *, reference: str, amount: str, plan: str) -> CheckoutSession:
        external_id = f"cs_test_{uuid.uuid4().hex[:16]}"
        logger.info(
            "STUB stripe checkout plan=%s amount=%s ref=%s (test-mode, no live keys)",
            plan,
            amount,
            reference,
        )
        return CheckoutSession(
            provider=self.name,
            url=f"https://checkout.stripe.invalid/c/pay/{external_id}",
            external_id=external_id,
            amount=_wire(amount),
        )

    def verify_webhook(self, payload: bytes, signature: str | None) -> ProviderEvent:
        if not self._secret or not signature:
            # fail closed: an unconfigured secret never trusts unsigned traffic
            raise ApiError("ERR_UNAUTHORIZED", "invalid webhook signature", 401)
        try:
            # stripe 11.1.1 ships construct_event untyped (R-P20 accommodation)
            event = stripe.Webhook.construct_event(payload, signature, self._secret)  # type: ignore[no-untyped-call]
        except Exception as exc:  # SignatureVerificationError / malformed JSON
            raise ApiError("ERR_UNAUTHORIZED", "invalid webhook signature", 401) from exc
        obj: dict[str, Any] = dict(event.get("data", {}).get("object", {}) or {})
        amount = obj.get("amount_total")
        if amount is None:
            amount = obj.get("amount_paid")
        return ProviderEvent(
            id=str(event.get("id", "")),
            type=str(event.get("type", "")),
            amount_minor=int(amount) if amount is not None else None,
            external_id=str(obj["id"]) if obj.get("id") else None,
        )


class _SandboxStubProvider:
    """bKash/Nagad tokenized checkout SHAPE (grant → create → execute, 04_TRD
    §3) with NO network: payment id and callback URL are stubs (live sandbox
    deferred until merchant onboarding, CONCERN)."""

    name: str = ""
    host: str = ""
    prefix: str = ""

    def create_checkout(self, *, reference: str, amount: str, plan: str) -> CheckoutSession:
        logger.info(
            "STUB %s tokenized checkout plan=%s amount=%s ref=%s (sandbox deferred)",
            self.name,
            plan,
            amount,
            reference,
        )
        payment_id = f"{self.prefix}{uuid.uuid4().hex[:16]}"
        return CheckoutSession(
            provider=self.name,
            url=f"https://{self.host}/{payment_id}",
            external_id=payment_id,
            amount=_wire(amount),
        )

    def verify_webhook(self, payload: bytes, signature: str | None) -> ProviderEvent:
        raise ApiError(
            "ERR_NOT_IMPLEMENTED", f"{self.name} callbacks land with the live sandbox", 501
        )


class BkashProvider(_SandboxStubProvider):
    name = "bkash"
    host = "bkash.checkout.invalid"
    prefix = "bkash-test-"


class NagadProvider(_SandboxStubProvider):
    name = "nagad"
    host = "nagad.checkout.invalid"
    prefix = "nagad-test-"


def get_payment_provider(name: str) -> PaymentProvider:
    if name == "stripe":
        return StripeProvider(get_settings().stripe_webhook_secret)
    stubs: dict[str, type[PaymentProvider]] = {
        "manual": ManualInvoiceProvider,
        "bkash": BkashProvider,
        "nagad": NagadProvider,
    }
    cls = stubs.get(name)
    if cls is None:
        raise ApiError("ERR_VALIDATION", "unknown payment provider", 400)
    return cls()
