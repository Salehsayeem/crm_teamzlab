"""Seed script stub — real seeding lands with Phase 1 models (05_Schema §2).

Run from backend/: python -m scripts.seed
"""

import os


def main() -> None:
    db = os.getenv("DATABASE_URL", "<unset>")
    print(f"[seed] stub: no models yet (P1.1); DATABASE_URL={db}")


if __name__ == "__main__":
    main()
