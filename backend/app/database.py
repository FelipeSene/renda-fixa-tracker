import os
import sqlite3
from contextlib import contextmanager
from pathlib import Path
from typing import Iterator


DATABASE_PATH = Path(
    os.environ.get(
        "INVESTMENT_TRACKER_DB",
        str(Path(__file__).resolve().parents[1] / "data" / "portfolio.sqlite3"),
    )
)


@contextmanager
def connect() -> Iterator[sqlite3.Connection]:
    DATABASE_PATH.parent.mkdir(parents=True, exist_ok=True)
    connection = sqlite3.connect(DATABASE_PATH)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys = ON")
    try:
        yield connection
        connection.commit()
    except Exception:
        connection.rollback()
        raise
    finally:
        connection.close()


def initialize_database() -> None:
    with connect() as connection:
        connection.executescript(
            """
            CREATE TABLE IF NOT EXISTS investments (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                product_type TEXT NOT NULL CHECK (product_type IN ('CDB', 'LCI', 'LCA')),
                issuer TEXT NOT NULL,
                name TEXT,
                principal TEXT NOT NULL,
                application_date TEXT NOT NULL,
                maturity_date TEXT NOT NULL,
                remuneration_mode TEXT NOT NULL CHECK (
                    remuneration_mode IN ('fixed', 'cdi_percent', 'ipca_plus')
                ),
                contract_rate TEXT NOT NULL,
                liquidity_mode TEXT NOT NULL CHECK (
                    liquidity_mode IN ('daily', 'after_date', 'maturity_only')
                ),
                first_redemption_date TEXT,
                settlement_days INTEGER,
                liquidity_notes TEXT NOT NULL DEFAULT '',
                is_archived INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS actual_observations (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                investment_id INTEGER NOT NULL REFERENCES investments(id) ON DELETE CASCADE,
                observed_on TEXT NOT NULL,
                gross_value TEXT,
                net_value TEXT,
                estimate_gross TEXT,
                estimate_net TEXT,
                estimate_status TEXT NOT NULL DEFAULT 'not_calculated',
                notes TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                CHECK (gross_value IS NOT NULL OR net_value IS NOT NULL)
            );

            CREATE TABLE IF NOT EXISTS indicator_observations (
                indicator_code TEXT NOT NULL,
                observation_date TEXT NOT NULL,
                value TEXT NOT NULL,
                retrieved_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                PRIMARY KEY (indicator_code, observation_date)
            );
            """
        )
        _ensure_column(connection, "investments", "is_archived", "INTEGER NOT NULL DEFAULT 0")
        _ensure_column(connection, "actual_observations", "estimate_gross", "TEXT")
        _ensure_column(connection, "actual_observations", "estimate_net", "TEXT")
        _ensure_column(
            connection,
            "actual_observations",
            "estimate_status",
            "TEXT NOT NULL DEFAULT 'not_calculated'",
        )
        _ensure_column(connection, "actual_observations", "estimate_message", "TEXT")


def _ensure_column(
    connection: sqlite3.Connection,
    table: str,
    column: str,
    definition: str,
) -> None:
    columns = {
        row["name"] for row in connection.execute(f"PRAGMA table_info({table})")
    }
    if column not in columns:
        connection.execute(f"ALTER TABLE {table} ADD COLUMN {column} {definition}")


def row_to_dict(row: sqlite3.Row) -> dict[str, object]:
    return dict(row)
