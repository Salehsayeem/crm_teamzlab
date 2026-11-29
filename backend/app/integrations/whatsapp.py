"""WhatsApp Cloud API adapter (04_TRD §3) — webhook signature verification and
the Meta client protocol behind which the real Graph HTTP client (httpx) is a
thin future adapter.

CONCERN (honest): the shipped provider is a STUB — no live Meta credentials
exist (live-sandbox task is gated on a real WABA, ops dependency). The stub
logs the send and returns a fake wamid; swap via set_meta_client().
"""

import hashlib
import hmac
import logging
import uuid
from typing import Protocol

logger = logging.getLogger("bikri.whatsapp")


def verify_signature(app_secret: str, raw_body: bytes, header: str | None) -> bool:
    """X-Hub-Signature-256 check (stdlib only) — must run BEFORE parsing the
    body (04_TRD §3). Fail closed: missing secret/header/prefix all reject."""
    if not app_secret or not header or not header.startswith("sha256="):
        return False
    expected = hmac.new(app_secret.encode("utf-8"), raw_body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, header[len("sha256=") :].strip())


class MetaClient(Protocol):
    """The Graph API surface this service needs. The real client pins
    settings.whatsapp_graph_version and uses settings.whatsapp_access_token."""

    def send_text(self, phone_number_id: str, to: str, body: str) -> str:
        """Send a free-form message; return the provider wamid."""
        ...

    def send_template(
        self,
        phone_number_id: str,
        to: str,
        template_name: str,
        language: str,
        params: list[str],
    ) -> str:
        """Send an approved template with positional body params; return wamid."""
        ...


class StubMetaClient:
    """Dev/stub provider — logs instead of calling Graph. NO live Meta calls."""

    def send_text(self, phone_number_id: str, to: str, body: str) -> str:
        logger.info(
            "STUB whatsapp text to phone_number_id=%s to=%s: %s",
            phone_number_id,
            to,
            body,
        )
        return f"wamid.stub.{uuid.uuid4().hex}"

    def send_template(
        self,
        phone_number_id: str,
        to: str,
        template_name: str,
        language: str,
        params: list[str],
    ) -> str:
        logger.info(
            "STUB whatsapp template=%s lang=%s to phone_number_id=%s to=%s params=%s",
            template_name,
            language,
            phone_number_id,
            to,
            params,
        )
        return f"wamid.stub.{uuid.uuid4().hex}"


_client: MetaClient | None = None


def get_meta_client() -> MetaClient:
    global _client
    if _client is None:
        _client = StubMetaClient()
    return _client


def set_meta_client(client: MetaClient) -> None:
    global _client
    _client = client
