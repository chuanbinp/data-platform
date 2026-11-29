"""Collect hourly day-ahead and integrated real-time NYISO zonal prices."""

from __future__ import annotations

import csv
import logging
from collections import Counter
from collections.abc import Callable, Iterator
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal, InvalidOperation
from io import StringIO
from uuid import uuid4
from zipfile import BadZipFile
from zoneinfo import ZoneInfo

import httpx

from data_platform.archives import read_zip_member
from data_platform.downloader import Downloader
from data_platform.ingestor import PostgresIngestor, vintage_table_sql

logger = logging.getLogger(__name__)
BASE_URL = "https://mis.nyiso.com/public/csv"
NEW_YORK = ZoneInfo("America/New_York")
DATASETS = {
    "day_ahead": "damlbmp",
    "real_time": "rtlbmp",
}
KEY_COLUMNS = ("delivery_hour", "ptid")
PRICE_COLUMNS = {
    "lbmp_usd_per_mwh": "LBMP ($/MWHr)",
    "losses_usd_per_mwh": "Marginal Cost Losses ($/MWHr)",
    "congestion_usd_per_mwh": "Marginal Cost Congestion ($/MWHr)",
}
CSV_COLUMNS = {"Time Stamp", "Name", "PTID", *PRICE_COLUMNS.values()}


class NYISOError(RuntimeError):
    """NYISO data could not be collected for the requested delivery date."""


def table_name(dataset: str) -> str:
    return f"nyiso_{dataset}_hourly_vintages"


def source_table_sql(schema: str, dataset: str):
    columns = {
        "delivery_hour": "timestamptz NOT NULL",
        "ptid": "integer NOT NULL",
        "zone_name": "text NOT NULL",
        "source_timestamp": "text NOT NULL",
        **dict.fromkeys(PRICE_COLUMNS, "numeric NOT NULL"),
    }
    return vintage_table_sql(schema, table_name(dataset), columns, KEY_COLUMNS)


def delivery_dates(
    dataset: str, today: date, start_date: date | None, end_date: date | None
) -> list[date]:
    """Use New York calendar dates, with an exclusive manual end date."""
    if dataset not in DATASETS:
        raise ValueError(f"Unknown NYISO dataset: {dataset}")
    if start_date is None and end_date is None:
        start_date = today - timedelta(days=7)
        end_date = today + timedelta(days=2 if dataset == "day_ahead" else 1)
    elif (
        start_date is None or end_date is None
        or not 1 <= (end_date - start_date).days <= 14
        or end_date > today
    ):
        raise ValueError("Supply both dates for a range of 1–14 completed New York days")
    return [start_date + timedelta(days=i) for i in range((end_date - start_date).days)]


def _utc_hours(local: datetime) -> list[datetime]:
    hours = set()
    for fold in (0, 1):
        utc = local.replace(tzinfo=NEW_YORK, fold=fold).astimezone(timezone.utc)
        if utc.astimezone(NEW_YORK).replace(tzinfo=None) == local:
            hours.add(utc)
    return sorted(hours)


def _price(value: str) -> Decimal:
    try:
        price = Decimal(value)
    except InvalidOperation as exc:
        raise ValueError("Invalid NYISO price") from exc
    if not price.is_finite():
        raise ValueError("NYISO prices must be finite")
    return price


def parse_prices(
    content: bytes, day: date, collected_at: datetime, *, partial: bool = False
) -> Iterator[dict]:
    reader = csv.DictReader(StringIO(content.decode("utf-8-sig")), strict=True)
    headers = reader.fieldnames or []
    if len(headers) != len(set(headers)) or not CSV_COLUMNS.issubset(headers):
        raise ValueError("Missing or duplicate NYISO CSV headers")

    rows = []
    for line, row in enumerate(reader, start=2):
        try:
            if None in row or any(row[column] is None for column in CSV_COLUMNS):
                raise ValueError("Wrong column count")
            stamp = row["Time Stamp"].strip()
            local = datetime.strptime(stamp, "%m/%d/%Y %H:%M")
            ptid, name = int(row["PTID"]), row["Name"].strip()
            if local.date() != day or local.minute or ptid <= 0 or not name:
                raise ValueError("Invalid delivery date, hour, or pricing location")
            prices = {field: _price(row[column]) for field, column in PRICE_COLUMNS.items()}
        except ValueError as exc:
            raise ValueError(f"CSV row {line}: {exc}") from exc
        rows.append((ptid, name, stamp, local, prices))

    if not rows and not partial:
        raise ValueError("Empty NYISO CSV")

    counts = Counter((ptid, local) for ptid, _, _, local, _ in rows)
    latest_hours = {}
    if partial:
        for ptid, local in counts:
            latest_hours[ptid] = max(local, latest_hours.get(ptid, local))
    occurrences = Counter()
    for ptid, name, stamp, local, prices in rows:
        key = (ptid, local)
        hours = _utc_hours(local)
        if len(hours) == 2 and counts[key] == 1 and latest_hours.get(ptid) == local:
            continue
        if counts[key] != len(hours):
            raise ValueError(f"Invalid or ambiguous delivery hour {stamp} for PTID {ptid}")
        yield {
            "delivery_hour": hours[occurrences[key]],
            "ptid": ptid,
            "zone_name": name,
            "source_timestamp": stamp,
            **prices,
            "observed_at": collected_at,
        }
        occurrences[key] += 1


class NYISOClient:
    def __init__(
        self, *, downloader: Downloader | None = None,
        now: Callable[[], datetime] | None = None,
    ) -> None:
        self._owns_downloader = downloader is None
        self._downloader = downloader if downloader is not None else Downloader()
        self._now = now or (lambda: datetime.now(timezone.utc))

    def __enter__(self) -> NYISOClient:
        return self

    def __exit__(self, *args) -> None:
        self.close()

    def close(self) -> None:
        if self._owns_downloader:
            self._downloader.close()

    def ingest(
        self, dataset: str, *, start_date: date | None = None, end_date: date | None = None,
        today: date | None = None, schema: str = "bronze",
        ingestor: PostgresIngestor | None = None, ingestion_run_id: str | None = None,
    ) -> int:
        """Load one market and commit each delivery day independently."""
        today = today or self._now().astimezone(NEW_YORK).date()
        days = delivery_dates(dataset, today, start_date, end_date)
        loader = ingestor if ingestor is not None else PostgresIngestor()
        run_id = str(uuid4()) if ingestion_run_id is None else ingestion_run_id
        archives = {}
        count = 0
        for day in days:
            count += loader.ingest(
                self._records_for_day(dataset, day, today, archives),
                schema=schema,
                table=table_name(dataset),
                key_columns=KEY_COLUMNS,
                ingestion_run_id=run_id,
                setup_sql=source_table_sql(schema, dataset),
            )
        return count

    def _records_for_day(self, dataset, day, today, archives):
        feed = DATASETS[dataset]
        base_url = f"{BASE_URL}/{feed}"
        member = f"{day:%Y%m%d}{feed}_zone.csv"
        partial = dataset == "real_time" and day == today
        optional = partial or (dataset == "day_ahead" and day > today)
        try:
            if day >= today - timedelta(days=7):
                try:
                    response = self._downloader.get(f"{base_url}/{member}")
                except httpx.HTTPStatusError as exc:
                    if exc.response.status_code != 404:
                        raise
                    if optional:
                        logger.info("NYISO %s %s has not been published", dataset, day)
                        return
                    if day >= today:
                        raise
                else:
                    yield from parse_prices(response.content, day, self._now(), partial=partial)
                    return

            month = day.replace(day=1)
            if month not in archives:
                url = f"{base_url}/{month:%Y%m%d}{feed}_zone_csv.zip"
                response = self._downloader.get(url)
                archives[month] = (response.content, self._now())
            content, collected_at = archives[month]
            yield from parse_prices(read_zip_member(content, member), day, collected_at)
        except (httpx.HTTPError, ValueError, csv.Error, BadZipFile, RuntimeError) as exc:
            raise NYISOError(f"NYISO {dataset} {day}: {exc}") from exc
