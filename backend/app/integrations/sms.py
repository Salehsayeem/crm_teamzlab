"""SmsProvider adapter (04_TRD §3) — dev console provider; the real BD
aggregator lands with bKash merchant onboarding (04_TRD §7.3)."""

import logging
from typing import Protocol

logger = logging.getLogger("bikri.sms")


class SmsProvider(Protocol):
    def send(self, target: str, text: str) -> None: ...


class DevConsoleSmsProvider:
    def send(self, target: str, text: str) -> None:
        logger.info("SMS to %s: %s", target, text)


_provider: SmsProvider | None = None


def get_sms_provider() -> SmsProvider:
    global _provider
    if _provider is None:
        _provider = DevConsoleSmsProvider()
    return _provider


def set_sms_provider(provider: SmsProvider) -> None:
    global _provider
    _provider = provider
