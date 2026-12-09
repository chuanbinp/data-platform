"""Tell the dashboard that a successful Gold build is ready to read."""

import logging
import os

import psycopg

logger = logging.getLogger(__name__)
CHANNEL = "analytics_refresh"


def notify():
    # Optional acceleration must never turn a successful data build into a failure.
    try:
        with psycopg.connect(
            host=os.getenv("POSTGRES_HOST", "postgres"),
            port=os.getenv("POSTGRES_PORT", "5432"),
            dbname=os.environ["POSTGRES_DB"],
            user=os.environ["POSTGRES_USER"],
            password=os.environ["POSTGRES_PASSWORD"],
            connect_timeout=3,
            options="-c statement_timeout=3000",
        ) as connection:
            connection.execute(
                "SELECT pg_notify(%s, %s)",
                (CHANNEL, os.getenv("DBT_GOLD_SCHEMA", "gold")),
            )
    except Exception as error:
        logger.warning(
            "Analytics notification skipped: error_type=%s", type(error).__name__
        )


if __name__ == "__main__":
    notify()
