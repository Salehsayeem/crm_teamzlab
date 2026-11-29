-- Local dev: app runtime role (NOBYPASSRLS) — 05_Schema §3.
-- The compose superuser (bikri) acts as the migration role; grants are kept
-- current by migration 0002's ALTER DEFAULT PRIVILEGES.
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'bikri_app') THEN
    CREATE ROLE bikri_app LOGIN NOBYPASSRLS PASSWORD 'app';
  END IF;
END $$;
