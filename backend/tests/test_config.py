def test_cors_origins_parse_from_env(monkeypatch):
    monkeypatch.setenv("CORS_ALLOW_ORIGINS", '["http://a.test", "http://b.test"]')
    from app.core.config import Settings

    s = Settings(_env_file=None)
    assert s.cors_allow_origins == ["http://a.test", "http://b.test"]


def test_secret_key_reads_env(monkeypatch):
    monkeypatch.setenv("STRIPE_SECRET_KEY", "sk_test_x")
    from app.core.config import Settings

    s = Settings(_env_file=None)
    assert s.stripe_secret_key == "sk_test_x"


def test_secret_key_defaults_empty(monkeypatch):
    monkeypatch.delenv("STRIPE_SECRET_KEY", raising=False)
    from app.core.config import Settings

    s = Settings(_env_file=None)
    assert s.stripe_secret_key == ""
