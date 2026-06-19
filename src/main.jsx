import React, { useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";

const REFRESH_MS = 5000;

function formatNumber(value, digits = 2) {
  if (value === null || value === undefined || Number.isNaN(value)) return "--";
  return Number(value).toLocaleString("zh-CN", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits
  });
}

function formatMoney(value) {
  if (value === null || value === undefined || Number.isNaN(value)) return "--";
  const number = Number(value);
  if (Math.abs(number) >= 100000000) return `${formatNumber(number / 100000000)} 亿`;
  if (Math.abs(number) >= 10000) return `${formatNumber(number / 10000)} 万`;
  return formatNumber(number);
}

function formatTime(value) {
  if (!value) return "--";
  return new Date(value).toLocaleString("zh-CN", {
    hour12: false,
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit"
  });
}

function Field({ label, value, tone }) {
  return (
    <div className="field">
      <span>{label}</span>
      <strong className={tone || ""}>{value}</strong>
    </div>
  );
}

function App() {
  const [quote, setQuote] = useState(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [lastRefresh, setLastRefresh] = useState(null);
  const [stocks, setStocks] = useState([]);
  const [selectedStockKey, setSelectedStockKey] = useState("");
  const [upper, setUpper] = useState("");
  const [lower, setLower] = useState("");
  const [alertsEnabled, setAlertsEnabled] = useState(true);
  const lastAlertRef = useRef("");
  const quoteRef = useRef(null);
  const selectedStockKeyRef = useRef("");

  const tone = useMemo(() => {
    if (!quote || quote.change === null) return "";
    if (quote.change > 0) return "rise";
    if (quote.change < 0) return "fall";
    return "";
  }, [quote]);

  async function loadQuote({ silent = false, force = false, stockKey = selectedStockKeyRef.current } = {}) {
    if (!stockKey) return;
    if (!silent) setLoading(true);
    try {
      const nextQuote = force ? await window.stockApi.refreshQuote(stockKey) : await window.stockApi.getQuote(stockKey);
      quoteRef.current = nextQuote;
      setQuote(nextQuote);
      setError(nextQuote.stale ? "数据源暂不可用，继续显示上次成功数据" : "");
      setLastRefresh(new Date());
    } catch (requestError) {
      setError(quoteRef.current ? "行情暂时未更新，继续显示上次成功数据" : "行情更新失败，请稍后重试");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    let isMounted = true;
    let unsubscribe = () => {};

    async function loadStocks() {
      const [nextStocks, activeStock] = await Promise.all([
        window.stockApi.listStocks(),
        window.stockApi.getActiveStock()
      ]);

      if (!isMounted) return;
      setStocks(nextStocks);
      selectedStockKeyRef.current = activeStock.key;
      setSelectedStockKey(activeStock.key);
    }

    loadStocks().catch(() => {
      setError("股票列表加载失败");
    });

    unsubscribe = window.stockApi.onActiveStockChanged((stock) => {
      selectedStockKeyRef.current = stock.key;
      setSelectedStockKey(stock.key);
    });

    return () => {
      isMounted = false;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (!selectedStockKey) return undefined;

    selectedStockKeyRef.current = selectedStockKey;
    quoteRef.current = null;
    lastAlertRef.current = "";
    setQuote(null);
    setError("");
    setLastRefresh(null);
    loadQuote({ force: true, stockKey: selectedStockKey });

    const timer = window.setInterval(() => {
      loadQuote({ silent: true, stockKey: selectedStockKey });
    }, REFRESH_MS);

    return () => window.clearInterval(timer);
  }, [selectedStockKey]);

  useEffect(() => {
    if (!alertsEnabled || !quote || quote.price === null) return;

    const upperValue = Number(upper);
    const lowerValue = Number(lower);
    let message = "";

    if (upper && quote.price >= upperValue) {
      message = `${quote.name} 已达到 ${formatNumber(quote.price)}，高于提醒价 ${formatNumber(upperValue)}`;
    } else if (lower && quote.price <= lowerValue) {
      message = `${quote.name} 已达到 ${formatNumber(quote.price)}，低于提醒价 ${formatNumber(lowerValue)}`;
    }

    if (message && lastAlertRef.current !== message) {
      lastAlertRef.current = message;
      window.stockApi.notify({ title: "股票价格提醒", body: message });
    }
  }, [alertsEnabled, lower, quote, upper]);

  async function handleStockChange(event) {
    const nextKey = event.target.value;
    selectedStockKeyRef.current = nextKey;
    setSelectedStockKey(nextKey);
    await window.stockApi.setActiveStock(nextKey);
  }

  const selectedStock = stocks.find((stock) => stock.key === selectedStockKey);
  const sourceUrl = quote?.sourceUrl || selectedStock?.quoteUrl || "https://quote.eastmoney.com/sz002990.html";

  return (
    <main className="shell">
      <section className="topbar">
        <div>
          <p className="eyebrow">实时行情监测 · {quote?.market || selectedStock?.market || "--"}</p>
          <h1>{quote?.name || selectedStock?.name || "股票"} <span>{quote?.code || selectedStock?.code || "--"}</span></h1>
        </div>
        <div className="actions">
          <label className="stockPicker">
            <span>股票</span>
            <select value={selectedStockKey} onChange={handleStockChange}>
              {stocks.map((stock) => (
                <option key={stock.key} value={stock.key}>
                  {stock.name} {stock.code}
                </option>
              ))}
            </select>
          </label>
          <button type="button" onClick={() => loadQuote({ force: true })} disabled={loading || !selectedStockKey}>
            {loading ? "刷新中" : "刷新"}
          </button>
          <button type="button" className="secondary" onClick={() => window.stockApi.openSource(selectedStockKey)}>
            打开原页面
          </button>
        </div>
      </section>

      <section className="quotePanel">
        <div>
          <span className="label">现价</span>
          <div className={`price ${tone}`}>{formatNumber(quote?.price)}</div>
          <div className={`delta ${tone}`}>
            {formatNumber(quote?.change)} / {formatNumber(quote?.changePercent)}%
            {quote?.currency ? <small>{quote.currency}</small> : null}
          </div>
        </div>
        <div className="status">
          <span className={error ? "dot error" : "dot"} />
          <span>
            {error || `行情时间 ${formatTime(quote?.updatedAt)}`}
            {quote?.sourceLabel ? ` · ${quote.sourceLabel}` : ""}
          </span>
          <small>本地刷新 {lastRefresh ? formatTime(lastRefresh) : "--"}，每 {REFRESH_MS / 1000} 秒自动更新</small>
        </div>
      </section>

      <section className="grid">
        <Field label="今开" value={formatNumber(quote?.open)} />
        <Field label="最高" value={formatNumber(quote?.high)} tone="rise" />
        <Field label="最低" value={formatNumber(quote?.low)} tone="fall" />
        <Field label="昨收" value={formatNumber(quote?.previousClose)} />
        <Field label="均价" value={formatNumber(quote?.average)} />
        <Field label="振幅" value={`${formatNumber(quote?.amplitude)}%`} />
        <Field label="换手率" value={`${formatNumber(quote?.turnoverRate)}%`} />
        <Field label="成交量" value={formatMoney(quote?.volume)} />
        <Field label="成交额" value={formatMoney(quote?.amount)} />
        <Field label="总市值" value={formatMoney(quote?.totalMarketCap)} />
        <Field label="流通市值" value={formatMoney(quote?.circulationMarketCap)} />
      </section>

      <section className="monitor">
        <div className="monitorHeader">
          <h2>价格提醒</h2>
          <label className="switch">
            <input
              type="checkbox"
              checked={alertsEnabled}
              onChange={(event) => setAlertsEnabled(event.target.checked)}
            />
            <span>开启</span>
          </label>
        </div>
        <div className="inputs">
          <label>
            高于或等于
            <input
              type="number"
              min="0"
              step="0.01"
              placeholder="例如 58.00"
              value={upper}
              onChange={(event) => setUpper(event.target.value)}
            />
          </label>
          <label>
            低于或等于
            <input
              type="number"
              min="0"
              step="0.01"
              placeholder="例如 52.00"
              value={lower}
              onChange={(event) => setLower(event.target.value)}
            />
          </label>
        </div>
      </section>

      <footer>
        数据来源：<button type="button" onClick={() => window.stockApi.openSource(selectedStockKey)}>{sourceUrl}</button>
      </footer>
    </main>
  );
}

createRoot(document.getElementById("root")).render(<App />);
