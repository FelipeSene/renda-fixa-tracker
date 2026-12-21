from dataclasses import dataclass
from datetime import date, datetime, timedelta
from decimal import Decimal, InvalidOperation

import httpx

from app.database import connect


BCB_SGS_URL = "https://api.bcb.gov.br/dados/serie/bcdata.sgs.{code}/dados"


class IndicatorUnavailableError(Exception):
    pass


@dataclass(frozen=True)
class IndicatorSeries:
    code: str
    observations: dict[date, Decimal]
    stale: bool

    @property
    def latest_date(self) -> date | None:
        return max(self.observations) if self.observations else None


def load_series(code: str, start: date, end: date) -> IndicatorSeries:
    if end < start:
        return IndicatorSeries(code=code, observations={}, stale=False)

    cached = _read_cached_series(code, start, end)
    stale = False
    try:
        fetched = _fetch_series(code, start, end)
        if fetched:
            _save_series(code, fetched)
            cached.update(fetched)
    except (httpx.HTTPError, ValueError, InvalidOperation) as error:
        if not cached:
            raise IndicatorUnavailableError(
                f"Não foi possível consultar a série SGS {code} e não há dados em cache."
            ) from error
        stale = True

    return IndicatorSeries(code=code, observations=cached, stale=stale)


def _fetch_series(code: str, start: date, end: date) -> dict[date, Decimal]:
    records: dict[date, Decimal] = {}
    window_start = start
    with httpx.Client(timeout=8.0) as client:
        while window_start <= end:
            window_end = min(end, window_start + timedelta(days=3650))
            response = client.get(
                BCB_SGS_URL.format(code=code),
                params={
                    "formato": "json",
                    "dataInicial": window_start.strftime("%d/%m/%Y"),
                    "dataFinal": window_end.strftime("%d/%m/%Y"),
                },
            )
            response.raise_for_status()
            payload = response.json()
            if not isinstance(payload, list):
                raise ValueError(f"Resposta inválida da série SGS {code}.")
            for item in payload:
                if not isinstance(item, dict):
                    raise ValueError(f"Registro inválido da série SGS {code}.")
                observation_date = datetime.strptime(item["data"], "%d/%m/%Y").date()
                value = Decimal(str(item["valor"]))
                records[observation_date] = value
            window_start = window_end + timedelta(days=1)
    return records


def _read_cached_series(code: str, start: date, end: date) -> dict[date, Decimal]:
    with connect() as connection:
        rows = connection.execute(
            """
            SELECT observation_date, value FROM indicator_observations
            WHERE indicator_code = ? AND observation_date >= ? AND observation_date <= ?
            ORDER BY observation_date
            """,
            (code, start.isoformat(), end.isoformat()),
        ).fetchall()
    return {
        date.fromisoformat(row["observation_date"]): Decimal(row["value"])
        for row in rows
    }


def _save_series(code: str, observations: dict[date, Decimal]) -> None:
    retrieved_at = datetime.now().isoformat(timespec="seconds")
    with connect() as connection:
        connection.executemany(
            """
            INSERT INTO indicator_observations (
                indicator_code, observation_date, value, retrieved_at
            ) VALUES (?, ?, ?, ?)
            ON CONFLICT(indicator_code, observation_date)
            DO UPDATE SET value = excluded.value, retrieved_at = excluded.retrieved_at
            """,
            [
                (code, observation_date.isoformat(), str(value), retrieved_at)
                for observation_date, value in observations.items()
            ],
        )
