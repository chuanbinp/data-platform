from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from io import BytesIO
from unittest.mock import Mock
from zipfile import ZipFile

import httpx
import pytest

from data_platform.downloader import Downloader
from data_platform.sources.nyiso import NYISOClient, NYISOError, delivery_dates, parse_prices

DAY = date(2026, 11, 27)
NOW = datetime(2026, 11, 28, 17, tzinfo=timezone.utc)
HEADER = "Time Stamp,Name,PTID,LBMP ($/MWHr),Marginal Cost Losses ($/MWHr),Marginal Cost Congestion ($/MWHr)\n"


def csv_prices(day, hours, price="-12.34"):
    return (HEADER + "".join(
        f"{day:%m/%d/%Y} {hour:02}:00,N.Y.C.,61761,{price},1.25,-0.05\n"
        for hour in hours
    )).encode()


@pytest.mark.parametrize("day,hours", [
    (DAY, list(range(24))),
    (date(2026, 3, 8), [0, 1, *range(3, 24)]),
    (date(2026, 11, 1), [0, 1, 1, *range(2, 24)]),
])
def test_delivery_dates_are_distinct_utc_hours(day, hours):
    rows = list(parse_prices(csv_prices(day, hours), day, NOW))
    start = rows[0]["delivery_hour"]
    assert [row["delivery_hour"] for row in rows] == [
        start + timedelta(hours=i) for i in range(len(hours))
    ]
    assert all(row["ptid"] == 61761 and row["observed_at"] == NOW for row in rows)
    assert rows[0]["lbmp_usd_per_mwh"] == Decimal("-12.34")


def test_partial_repeated_hour_waits_for_both_versions():
    day = date(2026, 11, 1)
    incomplete = csv_prices(day, [0, 1])
    rows = list(parse_prices(incomplete, day, NOW, partial=True))
    assert [row["source_timestamp"] for row in rows] == ["11/01/2026 00:00"]
    with pytest.raises(ValueError, match="ambiguous delivery hour"):
        list(parse_prices(incomplete, day, NOW))
    with pytest.raises(ValueError, match="ambiguous delivery hour"):
        list(parse_prices(csv_prices(day, [0, 1, 2]), day, NOW, partial=True))


@pytest.mark.parametrize("body", [b"html", csv_prices(DAY, [0, 0]), csv_prices(DAY, [0], "NaN")])
def test_reject_malformed_files(body):
    with pytest.raises(ValueError):
        list(parse_prices(body, DAY, NOW))


@pytest.mark.parametrize("problem", [None, "missing", "invalid"])
def test_backfill_reads_each_requested_day_from_one_archive(problem):
    start, second = date(2026, 11, 16), date(2026, 11, 17)
    content = BytesIO()
    with ZipFile(content, "w") as archive:
        archive.writestr("20261116damlbmp_zone.csv", csv_prices(start, [0]))
        if problem != "missing":
            archive.writestr("20261117damlbmp_zone.csv", csv_prices(second, [0]))
        archive.writestr("20261118damlbmp_zone.csv", "outside requested dates")
    payload = content.getvalue()
    if problem == "invalid":
        # Change the stored CSV without updating the member's CRC.
        second_csv = csv_prices(second, [0])
        payload = payload.replace(second_csv, second_csv.replace(b"1.25", b"9.99"), 1)
    urls, loaded = [], []

    def response(request):
        urls.append(request.url.path)
        return httpx.Response(200, content=payload)

    def ingest(records, **_):
        loaded.extend(records)
        return 1

    with httpx.Client(transport=httpx.MockTransport(response)) as http:
        client = NYISOClient(downloader=Downloader(client=http), now=lambda: NOW)
        args = dict(start_date=start, end_date=second + timedelta(days=1),
                    ingestor=Mock(ingest=ingest))
        if problem:
            with pytest.raises(NYISOError, match=f"day_ahead 2026-11-17.*(?i:{problem})"):
                client.ingest("day_ahead", **args)
        else:
            assert client.ingest("day_ahead", **args) == 2
    assert urls == ["/public/csv/damlbmp/20261101damlbmp_zone_csv.zip"]
    assert [row["source_timestamp"] for row in loaded] == (
        ["11/16/2026 00:00"] if problem else ["11/16/2026 00:00", "11/17/2026 00:00"]
    )


@pytest.mark.parametrize("market", ["day_ahead", "real_time"])
def test_scheduled_run_tolerates_unpublished_file(market):
    optional_day = NOW.date() + timedelta(days=market == "day_ahead")
    paths = []

    def response(request):
        day = datetime.strptime(request.url.path.split("/")[-1][:8], "%Y%m%d").date()
        paths.append(day)
        return httpx.Response(404) if day == optional_day else httpx.Response(
            200, content=csv_prices(day, [0])
        )

    with httpx.Client(transport=httpx.MockTransport(response)) as http:
        client = NYISOClient(downloader=Downloader(client=http), now=lambda: NOW)
        assert client.ingest(market, ingestor=Mock(ingest=lambda rows, **_: len(list(rows)))) == (
            8 if market == "day_ahead" else 7
        )
    assert paths[0] == NOW.date() - timedelta(days=7)
    assert paths[-1] == optional_day


def test_completed_daily_404_falls_back_to_archive():
    paths = []
    content = BytesIO()
    with ZipFile(content, "w") as archive:
        archive.writestr("20261127rtlbmp_zone.csv", csv_prices(DAY, [0]))

    def response(request):
        paths.append(request.url.path)
        if request.url.path.endswith(".zip"):
            return httpx.Response(200, content=content.getvalue())
        return httpx.Response(404)

    with httpx.Client(transport=httpx.MockTransport(response)) as http:
        client = NYISOClient(downloader=Downloader(client=http), now=lambda: NOW)
        assert client.ingest(
            "real_time", start_date=DAY, end_date=NOW.date(),
            ingestor=Mock(ingest=lambda rows, **_: len(list(rows))),
        ) == 1
    assert paths == [
        "/public/csv/rtlbmp/20261127rtlbmp_zone.csv",
        "/public/csv/rtlbmp/20261101rtlbmp_zone_csv.zip",
    ]


def test_invalid_archive_reports_market_and_date():
    with httpx.Client(transport=httpx.MockTransport(
        lambda _: httpx.Response(200, content=b"not a zip")
    )) as http:
        client = NYISOClient(downloader=Downloader(client=http), now=lambda: NOW)
        start = date(2026, 11, 16)
        with pytest.raises(NYISOError, match="real_time 2026-11-16"):
            client.ingest(
                "real_time", start_date=start, end_date=start + timedelta(days=1),
                ingestor=Mock(ingest=lambda rows, **_: len(list(rows))),
            )


@pytest.mark.parametrize("start,end", [(None, DAY), (DAY, DAY), (DAY, NOW.date() + timedelta(days=1)),
                                           (NOW.date() - timedelta(days=15), NOW.date())])
def test_manual_dates_must_be_completed_and_bounded(start, end):
    with pytest.raises(ValueError, match="1–14 completed"):
        delivery_dates("day_ahead", NOW.date(), start, end)
