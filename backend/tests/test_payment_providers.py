"""P2.16 payment provider specs — the one PaymentProvider interface (04_TRD §3).

Stripe webhook verification goes through stripe.Webhook.construct_event
(SDK 11.1.1, R-P20) against settings.stripe_webhook_secret — fail closed when
unconfigured. bKash/Nagad are tokenized-checkout SHAPE stubs (grant/create/
execute, live sandbox deferred — CONCERN); Manual is the working fallback
(BRS). Stub checkout URLs use the .invalid TLD — unresolvable by construction,
so no test path can look like a live provider call."""

import hashlib
import hmac
import json
import time
from decimal import Decimal

import pytest

from app.core.responses import ApiError

SECRET = "whsec_test_secret"


def _sign(payload: bytes, secret: str = SECRET, ts: int | None = None) -> str:
    t = ts if ts is not None else int(time.time())
    mac = hmac.new(secret.encode(), f"{t}.".encode() + payload, hashlib.sha256).hexdigest()
    return f"t={t},v1={mac}"


def _event_body(
    event_id: str = "evt_1",
    etype: str = "checkout.session.completed",
    amount: int = 99900,
) -> bytes:
    return json.dumps(
        {
            "id": event_id,
            "object": "event",
            "type": etype,
            "data": {
                "object": {
                    "id": "cs_ext_1",
                    "object": "checkout.session",
                    "amount_total": amount,
                    "amount_paid": amount,
                    "status": "complete",
                }
            },
        }
    ).encode()


# --- registry -----------------------------------------------------------------

REGISTRY_CASES = [
    ("manual", "ManualInvoiceProvider"),
    ("stripe", "StripeProvider"),
    ("bkash", "BkashProvider"),
    ("nagad", "NagadProvider"),
]


@pytest.mark.parametrize(("name", "cls"), REGISTRY_CASES)
def test_registry_returns_provider(name: str, cls: str) -> None:
    import app.services.payment_providers as pp

    provider = pp.get_payment_provider(name)
    assert type(provider).__name__ == cls


def test_unknown_provider_rejected() -> None:
    import app.services.payment_providers as pp

    with pytest.raises(ApiError) as ei:
        pp.get_payment_provider("paypal")
    assert (ei.value.code, ei.value.status) == ("ERR_VALIDATION", 400)


# --- stripe webhook signature (construct_event is the real verify path) -------

VALID = _sign(_event_body(), SECRET)
WRONG = _sign(_event_body(), "whsec_other")

STRIPE_VERIFY_CASES = [
    # (name, header, configured secret, tampered payload, accepted)
    ("valid signed payload", VALID, SECRET, False, True),
    ("tampered body", VALID, SECRET, True, False),
    ("signed with wrong secret", WRONG, SECRET, False, False),
    ("missing header", None, SECRET, False, False),
    ("empty header", "", SECRET, False, False),
    ("unconfigured secret", VALID, "", False, False),
]


@pytest.mark.parametrize(("name", "header", "conf", "tampered", "ok"), STRIPE_VERIFY_CASES)
def test_stripe_webhook_signature_table(
    name: str, header: str | None, conf: str, tampered: bool, ok: bool
) -> None:
    from app.services.payment_providers import StripeProvider

    payload = _event_body() + b" " if tampered else _event_body()
    provider = StripeProvider(conf)
    if ok:
        ev = provider.verify_webhook(payload, header)
        assert ev.id == "evt_1"
        assert ev.type == "checkout.session.completed"
        assert ev.amount_minor == 99900
        assert ev.external_id == "cs_ext_1"
    else:
        with pytest.raises(ApiError) as ei:
            provider.verify_webhook(payload, header)
        assert (ei.value.code, ei.value.status) == ("ERR_UNAUTHORIZED", 401), name


def test_stripe_invoice_paid_event_parsed() -> None:
    from app.services.payment_providers import StripeProvider

    body = json.dumps(
        {
            "id": "evt_2",
            "object": "event",
            "type": "invoice.paid",
            "data": {
                "object": {
                    "id": "in_ext_2",
                    "object": "invoice",
                    "amount_paid": 49900,
                }
            },
        }
    ).encode()
    ev = StripeProvider(SECRET).verify_webhook(body, _sign(body))
    assert (ev.id, ev.type, ev.amount_minor, ev.external_id) == (
        "evt_2",
        "invoice.paid",
        49900,
        "in_ext_2",
    )


def test_stripe_old_timestamp_rejected() -> None:
    # replay-protection: construct_event enforces the tolerance window
    from app.services.payment_providers import StripeProvider

    body = _event_body(event_id="evt_old")
    header = _sign(body, ts=int(time.time()) - 3600)
    with pytest.raises(ApiError):
        StripeProvider(SECRET).verify_webhook(body, header)


# --- checkout stubs (test-mode; NO live keys, CONCERN) ------------------------

STUB_CASES = [
    ("stripe", "cs_test_", "checkout.stripe.invalid"),
    ("bkash", "bkash-test-", "bkash.checkout.invalid"),
    ("nagad", "nagad-test-", "nagad.checkout.invalid"),
]


@pytest.mark.parametrize(("provider", "id_prefix", "url_host"), STUB_CASES)
def test_checkout_stub_shape(provider: str, id_prefix: str, url_host: str) -> None:
    import app.services.payment_providers as pp

    cs = pp.get_payment_provider(provider).create_checkout(
        reference="sub-1", amount="999.00", plan="pro"
    )
    assert cs.provider == provider
    assert cs.external_id.startswith(id_prefix)
    assert url_host in cs.url
    assert cs.external_id in cs.url


def test_manual_provider_has_no_hosted_checkout() -> None:
    import app.services.payment_providers as pp

    cs = pp.get_payment_provider("manual").create_checkout(
        reference="inv-1", amount="499.00", plan="starter"
    )
    assert cs.provider == "manual"
    assert cs.url == ""  # owner marks the invoice paid via endpoint (BRS fallback)
    assert cs.external_id == "inv-1"


@pytest.mark.parametrize("provider", ["bkash", "nagad", "manual"])
def test_non_stripe_webhooks_not_implemented(provider: str) -> None:
    import app.services.payment_providers as pp

    with pytest.raises(ApiError) as ei:
        pp.get_payment_provider(provider).verify_webhook(b"{}", None)
    assert (ei.value.code, ei.value.status) == ("ERR_NOT_IMPLEMENTED", 501)


def test_stub_amounts_stay_fixed_point_strings() -> None:
    # money crosses provider boundaries as fixed-point strings, never floats
    import app.services.payment_providers as pp

    cs = pp.get_payment_provider("bkash").create_checkout(
        reference="r", amount=Decimal("12495.00"), plan="business"
    )
    assert isinstance(cs.amount, str)
    assert cs.amount == "12495.00"
