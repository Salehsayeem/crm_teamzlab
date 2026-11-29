"""P2.14 webhook signature spec — X-Hub-Signature-256 verified BEFORE parse
(04_TRD §3: hmac + hashlib stdlib against settings.WHATSAPP_APP_SECRET)."""

import hashlib
import hmac

from app.integrations.whatsapp import verify_signature

APP_SECRET = "test-app-secret"
BODY = b'{"object":"whatsapp_business_account"}'


def _sign(secret: str, body: bytes) -> str:
    digest = hmac.new(secret.encode(), body, hashlib.sha256).hexdigest()
    return f"sha256={digest}"


def test_valid_signature_accepts():
    assert verify_signature(APP_SECRET, BODY, _sign(APP_SECRET, BODY)) is True


def test_tampered_body_rejects():
    assert verify_signature(APP_SECRET, BODY + b" ", _sign(APP_SECRET, BODY)) is False


def test_wrong_secret_rejects():
    assert verify_signature(APP_SECRET, BODY, _sign("other", BODY)) is False


def test_missing_header_rejects():
    assert verify_signature(APP_SECRET, BODY, None) is False
    assert verify_signature(APP_SECRET, BODY, "") is False


def test_non_sha256_prefix_rejects():
    # sha1 = legacy X-Hub-Signature — must not be accepted (04_TRD §3)
    digest = hmac.new(APP_SECRET.encode(), BODY, hashlib.sha1).hexdigest()
    assert verify_signature(APP_SECRET, BODY, f"sha1={digest}") is False


def test_empty_app_secret_rejects():
    # unconfigured secret = fail closed, never trust unsigned traffic
    assert verify_signature("", BODY, _sign("", BODY)) is False


def test_surrounding_whitespace_in_header_ignored():
    assert verify_signature(APP_SECRET, BODY, _sign(APP_SECRET, BODY) + " ") is True
