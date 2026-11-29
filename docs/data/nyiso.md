# NYISO zonal electricity prices

[Back to data sources](../../README.md#data-sources)

NYISO publishes [day-ahead zonal prices (P-2A)](https://mis.nyiso.com/public/P-2Alist.htm)
and [integrated real-time zonal prices (P-4A)](https://mis.nyiso.com/public/P-4Alist.htm).
Both feeds have hourly prices in USD/MWh, including loss and congestion components.
Each file covers all published pricing locations. New York City is PTID `61761`.

## Collect or backfill prices

Enable `nyiso_ingestion` in Airflow. The DAG needs no API key. Every 15 minutes
it refreshes today and the previous seven New York delivery dates for both
markets, plus tomorrow's day-ahead file when published. Today's real-time
file fills in as NYISO publishes prices.

For the initial two-week load, trigger the DAG with `start_date` set to 14
days before today and `end_date` set to today, using New York dates. The
start date is inclusive and the end date is exclusive. For example, this
configuration collects November 14–27, 2026:

```json
{"start_date": "2026-11-14", "end_date": "2026-11-28"}
```

Manual runs support 1–14 completed delivery days. The client reads recent
daily CSVs directly and gets older or missing completed daily files from the
monthly ZIP. The shared ZIP reader opens the archive in memory and reads only
the requested CSV members. To check for older corrections, rerun the affected
dates manually.

## Warehouse tables

| Layer | Relations | Grain |
| --- | --- | --- |
| Bronze and Silver | `nyiso_day_ahead_hourly_vintages`, `nyiso_real_time_hourly_vintages` | Delivery hour × PTID × collected version per market |
| Gold | `nyiso_price_hourly_history` | Market × delivery hour × PTID × collected version |

`delivery_hour` is the source hour normalized to UTC. `source_timestamp`
retains the original New York clock reading. On the fall-back day, the first
repeated hour is EDT and the second is EST. For a current-day real-time file,
the parser defers a lone ambiguous hour while it is the latest for that
location. If a later hour is already present, the file fails validation.

Each market and date is loaded in one transaction. Identical replays add zero
rows. Changed prices create new versions, including reversions. The collection
timestamp is when the platform downloaded the CSV or archive, including
during a historical backfill.

Query NYC prices collected as of a UTC cutoff:

```sql
select market, delivery_hour, lbmp_usd_per_mwh
from gold.nyiso_price_hourly_history
where ptid = 61761
  and known_from <= timestamptz '2026-11-28 17:00:00+00'
  and (known_until > timestamptz '2026-11-28 17:00:00+00' or known_until is null)
order by delivery_hour, market;
```

Use a cutoff after your own collection began. A file downloaded during a
backfill becomes known to the platform at download time.
