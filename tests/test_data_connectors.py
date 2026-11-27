"""Data parsing, ticker normalisation, importers and REST failure handling."""
import json
from datetime import datetime, timezone
from pathlib import Path

import httpx
import pytest

from data_connectors.csv_import import import_candles, import_trades_csv, load_captured_chain
from data_connectors.delta_rest import DeltaAPIError, DeltaRestClient
from data_connectors.normalize import (
    ParseError,
    l2_to_book,
    parse_option_symbol,
    ticker_to_quote,
    tickers_to_chain,
    to_float,
    ws_ticker_to_quote,
)
from data_connectors.schema import DataSource, OptionType

FIX = Path(__file__).parent / "fixtures"
ROOT = Path(__file__).resolve().parents[1]


def test_to_float_handles_delta_numeric_strings():
    assert to_float("1.1669E+5") == 116690.0  # real Delta L2 'depth' field format
    assert to_float("0.001000000000000000") == 0.001
    assert to_float(None) is None and to_float("") is None and to_float("null") is None
    assert to_float("nan") is None and to_float("abc") is None


def test_parse_option_symbol_and_default_settlement():
    cp, und, k, exp = parse_option_symbol("P-BTC-63200-281126")
    assert cp == OptionType.PUT and und == "BTC" and k == 63200
    assert exp == datetime(2026, 11, 28, 12, tzinfo=timezone.utc)  # 12:00 UTC verified from /v2/products
    _, _, _, exp2 = parse_option_symbol("C-ETH-1700-291126", "2026-11-29T12:00:00Z")
    assert exp2.isoformat() == "2026-11-29T12:00:00+00:00"
    with pytest.raises(ParseError):
        parse_option_symbol("BTCUSD")


def test_real_rest_ticker_normalisation():
    body = json.loads((FIX / "rest_tickers_btc.json").read_text())
    q = ticker_to_quote(body["result"][2], DataSource.HISTORICAL)
    t = body["result"][2]
    assert q.symbol == t["symbol"]
    assert q.mark_iv == float(t["quotes"]["mark_iv"])
    assert q.delta == float(t["greeks"]["delta"]) and q.vega == float(t["greeks"]["vega"])
    assert q.contract_value == 0.001
    assert q.best_bid == float(t["quotes"]["best_bid"]) and q.best_ask == float(t["quotes"]["best_ask"])
    assert q.source == DataSource.HISTORICAL


def test_chain_skips_non_options_and_reports_bad_rows():
    body = json.loads((FIX / "rest_tickers_btc.json").read_text())
    rows = body["result"][:5] + [{"contract_type": "perpetual_futures", "symbol": "BTCUSD", "underlying_asset_symbol": "BTC"},
                                  {"contract_type": "call_options", "symbol": "C-BTC-BAD", "underlying_asset_symbol": "BTC", "timestamp": 1}]
    snap, warns = tickers_to_chain(rows, "BTC", DataSource.LIVE)
    assert len(snap.quotes) == 5
    assert len(warns) == 1 and "C-BTC-BAD" in warns[0]


def test_missing_fields_become_none_not_invented():
    t = {"symbol": "C-BTC-70000-281126", "contract_type": "call_options", "timestamp": 1795767714738638,
         "quotes": {"best_bid": None, "best_ask": "12"}, "greeks": None}
    q = ticker_to_quote(t)
    assert q.best_bid is None and q.delta is None and q.mid is None and q.spread_bps is None


def test_real_ws_ticker_compact_format():
    msg = json.loads((FIX / "ws_samples.json").read_text())["ticker"]
    qs = ws_ticker_to_quote(msg)
    assert len(qs) == len(msg["d"])
    d0 = msg["d"][0]
    q = next(x for x in qs if x.symbol == d0["s"])
    assert q.delta == float(d0["g"][0]) and q.vega == float(d0["g"][4])  # documented order: delta,gamma,rho,theta,vega
    assert q.best_ask == float(d0["q"][0]) and q.best_bid == float(d0["q"][2])
    assert q.mark_iv == float(d0["qiv"][2])


def test_rest_and_ws_l2_books_parse_and_sort():
    rest = json.loads((FIX / "rest_l2_book.json").read_text())["result"]
    b = l2_to_book(rest)
    assert b.bids == sorted(b.bids, key=lambda l: -l.price) and b.asks == sorted(b.asks, key=lambda l: l.price)
    assert b.best_bid() < b.best_ask()
    ws = json.loads((FIX / "ws_samples.json").read_text())["ob_l2"]
    b2 = l2_to_book(ws)
    assert b2.symbol == ws["sy"] and len(b2.asks) == len(ws["a"])
    junk = l2_to_book({"buy": [{"price": "0", "size": 5}, {"price": "10", "size": "x"}, {"price": "9", "size": 3}], "sell": []})
    assert [l.price for l in junk.bids] == [9.0]


def test_captured_chain_loader_labels_historical():
    snap, manifest = load_captured_chain(ROOT / "data" / "captured", "BTC")
    assert snap.source == DataSource.HISTORICAL and len(snap.quotes) > 100
    assert manifest["base_url"] == "https://api.india.delta.exchange"
    assert all(q.source == DataSource.HISTORICAL for q in snap.quotes)


def test_trade_csv_importer_validates(tmp_path):
    p = tmp_path / "t.csv"
    p.write_text("timestamp,symbol,price,size,side\n"
                 "1795767714000000,BTCUSD,61000,10,buy\n"
                 "1795767713000000,BTCUSD,60990,5,sell\n"
                 "1795767713000000,BTCUSD,60990,5,sell\n"
                 "1795767715000000,BTCUSD,-1,5,sell\n")
    df, rep = import_trades_csv(p)
    assert rep.rows_in == 4 and rep.rows_out == 2 and rep.dropped_invalid == 1 and rep.dropped_duplicates == 1
    assert df["timestamp"].is_monotonic_increasing and (df["source"] == "HISTORICAL").all()
    bad = tmp_path / "b.csv"
    bad.write_text("foo,bar\n1,2\n")
    with pytest.raises(ValueError):
        import_trades_csv(bad)


def test_candle_import_from_captured_file():
    df = import_candles(ROOT / "data" / "captured" / "candles" / "BTCUSD_1h.json")
    assert len(df) > 1000 and df["timestamp"].is_monotonic_increasing


# ------------------------------------------------------------------ REST failure handling
def _client(handler) -> DeltaRestClient:
    c = DeltaRestClient(transport=httpx.MockTransport(handler), max_retries=3)
    return c


def test_rest_retries_server_errors_then_succeeds(monkeypatch):
    monkeypatch.setattr("time.sleep", lambda s: None)
    calls = {"n": 0}

    def h(req):
        calls["n"] += 1
        if calls["n"] < 3:
            return httpx.Response(503, json={"success": False})
        return httpx.Response(200, json={"success": True, "result": [{"symbol": "x"}]})

    assert _client(h).option_tickers("BTC") == [{"symbol": "x"}]
    assert calls["n"] == 3


def test_rest_honours_rate_limit_header(monkeypatch):
    slept = []
    monkeypatch.setattr("time.sleep", lambda s: slept.append(s))
    seq = iter([httpx.Response(429, headers={"X-RATE-LIMIT-RESET": "1500"}), httpx.Response(200, json={"success": True, "result": []})])
    assert _client(lambda r: next(seq)).option_tickers("BTC") == []
    assert slept and abs(slept[0] - 1.5) < 1e-9


def test_rest_rejects_unsuccessful_or_malformed_responses(monkeypatch):
    monkeypatch.setattr("time.sleep", lambda s: None)
    with pytest.raises(DeltaAPIError):
        _client(lambda r: httpx.Response(200, json={"success": False, "error": {"code": "bad"}})).option_tickers("BTC")
    with pytest.raises(DeltaAPIError):
        _client(lambda r: httpx.Response(200, text="<html>")).option_tickers("BTC")
    with pytest.raises(DeltaAPIError):
        _client(lambda r: httpx.Response(200, json={"success": True})).option_tickers("BTC")


def test_rest_network_failure_raises_retryable(monkeypatch):
    monkeypatch.setattr("time.sleep", lambda s: None)

    def h(req):
        raise httpx.ConnectError("down")

    with pytest.raises(DeltaAPIError) as e:
        _client(h).option_tickers("BTC")
    assert e.value.retryable
