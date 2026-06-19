const { app, BrowserWindow, ipcMain, shell, Notification, Menu, Tray, nativeImage } = require("electron");
const fs = require("node:fs");
const path = require("node:path");

const STOCKS = [
  {
    key: "sz002990",
    code: "002990",
    secid: "0.002990",
    symbol: "sz002990",
    name: "盛视科技",
    shortName: "盛视",
    market: "A股",
    currency: "CNY",
    quoteUrl: "https://quote.eastmoney.com/sz002990.html",
    providers: ["tencentCn", "eastmoney"]
  },
  {
    key: "spcx",
    code: "SPCX",
    symbol: "SPCX",
    name: "SpaceX",
    fullName: "Space Exploration Technologies Corp.",
    shortName: "SPCX",
    market: "US",
    currency: "USD",
    quoteUrl: "https://www.nasdaq.com/market-activity/stocks/spcx",
    providers: ["nasdaq", "cnbc"]
  }
];

const STOCKS_BY_KEY = new Map(STOCKS.map((stock) => [stock.key, stock]));
const DEFAULT_STOCK_KEY = STOCKS[0].key;
const REQUEST_TIMEOUT_MS = 4500;
const CACHE_TTL_MS = 2500;
const QUOTE_REFRESH_MS = 5000;

const eastmoneyFields = [
  "f43",
  "f44",
  "f45",
  "f46",
  "f47",
  "f48",
  "f50",
  "f57",
  "f58",
  "f60",
  "f71",
  "f84",
  "f85",
  "f86",
  "f116",
  "f117",
  "f152",
  "f168",
  "f169",
  "f170"
].join(",");

let mainWindow = null;
let tray = null;
let quotePollTimer = null;
let activeStockKey = DEFAULT_STOCK_KEY;
const quoteCache = new Map();
const quoteRequests = new Map();

const hasSingleInstanceLock = app.requestSingleInstanceLock();

if (!hasSingleInstanceLock) {
  app.quit();
}

function writeLog(message, error) {
  const timestamp = new Date().toISOString();
  const detail = error && error.stack ? error.stack : error ? String(error) : "";
  const line = `[${timestamp}] ${message}${detail ? `\n${detail}` : ""}\n`;

  try {
    const logDir = path.join(app.getPath("userData"), "logs");
    fs.mkdirSync(logDir, { recursive: true });
    fs.appendFileSync(path.join(logDir, "main.log"), line);
  } catch (logError) {
    console.error(line);
    console.error(logError);
  }
}

process.on("uncaughtException", (error) => {
  writeLog("uncaughtException", error);
});

process.on("unhandledRejection", (reason) => {
  writeLog("unhandledRejection", reason);
});

function getStock(key = activeStockKey) {
  return STOCKS_BY_KEY.get(key) || STOCKS_BY_KEY.get(DEFAULT_STOCK_KEY);
}

function listStocks() {
  return STOCKS.map(({ key, code, name, fullName, shortName, market, currency, quoteUrl }) => ({
    key,
    code,
    name,
    fullName,
    shortName,
    market,
    currency,
    quoteUrl
  }));
}

function getActiveStockInfo() {
  return listStocks().find((stock) => stock.key === activeStockKey) || listStocks()[0];
}

function scaled(value, scale = 2) {
  if (value === undefined || value === null || value === "-") return null;
  return Number(value) / 10 ** scale;
}

function money(value) {
  if (value === undefined || value === null || value === "-") return null;
  return Number(value);
}

function numberOrNull(value) {
  if (value === undefined || value === null || value === "" || value === "-" || value === "NA") return null;
  const number = Number(String(value).replace(/[$,%+,]/g, "").trim());
  return Number.isFinite(number) ? number : null;
}

function nonZeroNumberOrNull(value) {
  const number = numberOrNull(value);
  return number === 0 ? null : number;
}

function marketCapYi(value) {
  const number = numberOrNull(value);
  return number === null ? null : number * 100000000;
}

function formatPrice(value) {
  if (value === null || value === undefined || Number.isNaN(value)) return "--";
  return Number(value).toFixed(2);
}

function formatPercent(value) {
  if (value === null || value === undefined || Number.isNaN(value)) return "--";
  const sign = value > 0 ? "+" : "";
  return `${sign}${Number(value).toFixed(2)}%`;
}

function parseTencentTime(value) {
  if (!/^\d{14}$/.test(value || "")) return new Date().toISOString();
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(4, 6)) - 1;
  const day = Number(value.slice(6, 8));
  const hour = Number(value.slice(8, 10));
  const minute = Number(value.slice(10, 12));
  const second = Number(value.slice(12, 14));
  return new Date(year, month, day, hour, minute, second).toISOString();
}

function parseUsTimestamp(value) {
  if (!value) return new Date().toISOString();
  const parsed = new Date(value.replace(/\sET$/, " GMT-0400"));
  return Number.isNaN(parsed.getTime()) ? new Date().toISOString() : parsed.toISOString();
}

function withQuoteMeta(stock, quote, source, sourceLabel) {
  return {
    key: stock.key,
    code: stock.code,
    name: quote.name || stock.name,
    fullName: stock.fullName,
    shortName: stock.shortName || stock.name,
    market: stock.market,
    currency: stock.currency,
    sourceUrl: stock.quoteUrl,
    ...quote,
    source,
    sourceLabel,
    stale: false,
    receivedAt: new Date().toISOString()
  };
}

function normalizeEastmoneyQuote(raw, stock) {
  const data = raw && raw.data;
  if (!data) {
    throw new Error(raw && raw.msg ? raw.msg : "东方财富接口未返回行情数据");
  }

  const scale = Number(data.f152 || 2);
  return withQuoteMeta(stock, {
    code: data.f57 || stock.code,
    name: data.f58 || stock.name,
    price: scaled(data.f43, scale),
    open: scaled(data.f46, scale),
    high: scaled(data.f44, scale),
    low: scaled(data.f45, scale),
    previousClose: scaled(data.f60, scale),
    average: scaled(data.f71, scale),
    change: scaled(data.f169, scale),
    changePercent: scaled(data.f170, 2),
    turnoverRate: scaled(data.f168, 2),
    amplitude: scaled(data.f50, 2),
    volume: money(data.f47),
    amount: money(data.f48),
    totalMarketCap: money(data.f116),
    circulationMarketCap: money(data.f117),
    updatedAt: data.f86 ? new Date(Number(data.f86) * 1000).toISOString() : new Date().toISOString()
  }, "eastmoney", "东方财富");
}

function normalizeTencentCnQuote(text, stock) {
  const match = text.match(/="([^"]*)"/);
  if (!match) throw new Error("腾讯行情接口未返回行情数据");

  const values = match[1].split("~");
  const amountParts = (values[35] || "").split("/");
  const amount = numberOrNull(amountParts[2]) ?? (numberOrNull(values[37]) === null ? null : numberOrNull(values[37]) * 10000);

  const quote = {
    code: values[2] || stock.code,
    name: stock.name,
    price: numberOrNull(values[3]),
    open: numberOrNull(values[5]),
    high: numberOrNull(values[33]),
    low: numberOrNull(values[34]),
    previousClose: numberOrNull(values[4]),
    average: numberOrNull(values[51]),
    change: numberOrNull(values[31]),
    changePercent: numberOrNull(values[32]),
    turnoverRate: numberOrNull(values[38]),
    amplitude: numberOrNull(values[43]),
    volume: numberOrNull(values[36] || values[6]),
    amount,
    totalMarketCap: marketCapYi(values[45]),
    circulationMarketCap: marketCapYi(values[44]),
    updatedAt: parseTencentTime(values[30])
  };

  if (quote.price === null) throw new Error("腾讯行情接口价格为空");
  return withQuoteMeta(stock, quote, "tencent", "腾讯行情");
}

function normalizeNasdaqQuote(raw, stock) {
  const data = raw && raw.data;
  const primary = data && data.primaryData;
  const secondary = data && data.secondaryData;
  if (!primary && !secondary) throw new Error("Nasdaq 接口未返回行情数据");

  const price = numberOrNull(primary?.lastSalePrice) ?? numberOrNull(secondary?.lastSalePrice);
  if (price === null) throw new Error("Nasdaq 接口价格为空");

  return withQuoteMeta(stock, {
    name: stock.name,
    price,
    open: null,
    high: null,
    low: null,
    previousClose: numberOrNull(secondary?.lastSalePrice),
    average: null,
    change: numberOrNull(primary?.netChange) ?? numberOrNull(secondary?.netChange),
    changePercent: numberOrNull(primary?.percentageChange) ?? numberOrNull(secondary?.percentageChange),
    turnoverRate: null,
    amplitude: null,
    volume: numberOrNull(primary?.volume) ?? numberOrNull(secondary?.volume),
    amount: null,
    totalMarketCap: null,
    circulationMarketCap: null,
    updatedAt: parseUsTimestamp(primary?.lastTradeTimestamp || secondary?.lastTradeTimestamp),
    marketStatus: data.marketStatus,
    exchange: data.exchange
  }, "nasdaq", "Nasdaq");
}

function normalizeCnbcQuote(raw, stock) {
  const quote = raw?.QuickQuoteResult?.QuickQuote?.[0];
  if (!quote) throw new Error("CNBC 接口未返回行情数据");

  const price = numberOrNull(quote.last);
  if (price === null) throw new Error("CNBC 接口价格为空");

  return withQuoteMeta(stock, {
    name: stock.name,
    price,
    open: nonZeroNumberOrNull(quote.open),
    high: nonZeroNumberOrNull(quote.high),
    low: nonZeroNumberOrNull(quote.low),
    previousClose: numberOrNull(quote.prev_prev_closing || quote.previous_day_closing),
    average: null,
    change: numberOrNull(quote.change),
    changePercent: numberOrNull(quote.change_pct),
    turnoverRate: null,
    amplitude: null,
    volume: numberOrNull(quote.fullVolume || quote.volume),
    amount: null,
    totalMarketCap: numberOrNull(quote.FundamentalData?.mktcap),
    circulationMarketCap: null,
    updatedAt: quote.last_time_msec ? new Date(Number(quote.last_time_msec)).toISOString() : new Date().toISOString(),
    marketStatus: quote.curmktstatus,
    exchange: quote.exchange
  }, "cnbc", "CNBC");
}

async function fetchWithTimeout(url, options = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const response = await fetch(url, {
      ...options,
      signal: controller.signal,
      cache: "no-store"
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    return response;
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchEastmoneyQuote(stock) {
  const url = `https://push2.eastmoney.com/api/qt/stock/get?secid=${stock.secid}&fields=${eastmoneyFields}&ut=fa5fd1943c7b386f172d6893dbfba10b`;
  const response = await fetchWithTimeout(url, {
    headers: {
      "User-Agent": "Mozilla/5.0 A Stock Monitor",
      Referer: stock.quoteUrl
    }
  });

  return normalizeEastmoneyQuote(await response.json(), stock);
}

async function fetchTencentCnQuote(stock) {
  const response = await fetchWithTimeout(`https://qt.gtimg.cn/q=${stock.symbol}&_=${Date.now()}`, {
    headers: {
      "User-Agent": "Mozilla/5.0 A Stock Monitor",
      Referer: "https://gu.qq.com/"
    }
  });

  const buffer = Buffer.from(await response.arrayBuffer());
  let text = buffer.toString("utf8");

  try {
    text = new TextDecoder("gbk").decode(buffer);
  } catch {
    // Numeric fields are ASCII, so UTF-8 fallback is enough if GBK decoding is unavailable.
  }

  return normalizeTencentCnQuote(text, stock);
}

async function fetchNasdaqQuote(stock) {
  const response = await fetchWithTimeout(`https://api.nasdaq.com/api/quote/${stock.symbol}/info?assetclass=stocks&_=${Date.now()}`, {
    headers: {
      Accept: "application/json, text/plain, */*",
      "User-Agent": "Mozilla/5.0 A Stock Monitor",
      Referer: "https://www.nasdaq.com/"
    }
  });

  return normalizeNasdaqQuote(await response.json(), stock);
}

async function fetchCnbcQuote(stock) {
  const response = await fetchWithTimeout(`https://quote.cnbc.com/quote-html-webservice/quote.htm?symbols=${stock.symbol}&requestMethod=quick&noform=1&fund=1&output=json&_=${Date.now()}`, {
    headers: {
      Accept: "application/json, text/plain, */*",
      "User-Agent": "Mozilla/5.0 A Stock Monitor",
      Referer: "https://www.cnbc.com/"
    }
  });

  return normalizeCnbcQuote(await response.json(), stock);
}

const providerFns = {
  eastmoney: fetchEastmoneyQuote,
  tencentCn: fetchTencentCnQuote,
  nasdaq: fetchNasdaqQuote,
  cnbc: fetchCnbcQuote
};

async function fetchQuote(stock) {
  let lastError = null;
  const providerErrors = [];

  for (let attempt = 1; attempt <= 2; attempt += 1) {
    for (const providerName of stock.providers) {
      const provider = providerFns[providerName];
      if (!provider) continue;

      try {
        return await provider(stock);
      } catch (error) {
        lastError = error;
        providerErrors.push(`${providerName}#${attempt}: ${error.message || String(error)}`);
      }
    }
  }

  writeLog(`All quote providers failed for ${stock.code}: ${providerErrors.join(" | ")}`, lastError);
  throw lastError || new Error("所有行情数据源都不可用");
}

function getCachedQuote(stockKey) {
  return quoteCache.get(stockKey);
}

async function updateQuote({ force = false, stockKey = activeStockKey } = {}) {
  const stock = getStock(stockKey);
  const cacheEntry = getCachedQuote(stock.key);

  if (!force && cacheEntry && Date.now() - cacheEntry.receivedAtMs < CACHE_TTL_MS) {
    return cacheEntry.quote;
  }

  if (quoteRequests.has(stock.key) && !force) {
    return quoteRequests.get(stock.key);
  }

  const request = fetchQuote(stock)
    .then((quote) => {
      quoteCache.set(stock.key, {
        quote,
        receivedAtMs: Date.now()
      });

      if (stock.key === activeStockKey) updateTray(quote);
      return quote;
    })
    .catch((error) => {
      const fallbackCache = getCachedQuote(stock.key);
      if (fallbackCache) {
        const staleQuote = {
          ...fallbackCache.quote,
          stale: true,
          staleReason: error.message || "行情更新失败"
        };
        if (stock.key === activeStockKey) updateTray(staleQuote, error);
        return staleQuote;
      }

      if (stock.key === activeStockKey) updateTray(null, error);
      throw new Error("行情更新失败，所有数据源暂时不可用");
    })
    .finally(() => {
      if (quoteRequests.get(stock.key) === request) quoteRequests.delete(stock.key);
    });

  quoteRequests.set(stock.key, request);
  return request;
}

function notifyActiveStockChanged() {
  for (const win of BrowserWindow.getAllWindows()) {
    win.webContents.send("stock:activeChanged", getActiveStockInfo());
  }
}

function setActiveStock(key) {
  const stock = getStock(key);
  activeStockKey = stock.key;
  const cached = getCachedQuote(stock.key);
  updateTray(cached?.quote || null);
  notifyActiveStockChanged();
  updateQuote({ force: true, stockKey: stock.key }).catch(() => {});
  return getActiveStockInfo();
}

function createTrayIcon() {
  return nativeImage.createFromDataURL(
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lZqfXwAAAABJRU5ErkJggg=="
  );
}

function buildTrayMenu(quote, error) {
  const stock = getStock(activeStockKey);
  const priceLabel = quote
    ? `${quote.name} ${quote.code}  ${formatPrice(quote.price)}  ${formatPercent(quote.changePercent)}`
    : `${stock.name} ${stock.code}`;

  return Menu.buildFromTemplate([
    {
      label: priceLabel,
      enabled: false
    },
    {
      label: quote?.stale
        ? `状态：显示缓存，${error?.message || "数据源暂不可用"}`
        : error
          ? `状态：${error.message || "行情更新失败"}`
          : `行情时间：${quote ? new Date(quote.updatedAt).toLocaleTimeString("zh-CN", { hour12: false }) : "--"}${quote?.sourceLabel ? ` · ${quote.sourceLabel}` : ""}`,
      enabled: false
    },
    { type: "separator" },
    {
      label: "切换股票",
      submenu: STOCKS.map((item) => ({
        label: `${item.name} ${item.code}`,
        type: "radio",
        checked: item.key === activeStockKey,
        click: () => setActiveStock(item.key)
      }))
    },
    {
      label: "显示主窗口",
      click: showMainWindow
    },
    {
      label: "立即刷新",
      click: () => updateQuote({ force: true, stockKey: activeStockKey }).catch(() => {})
    },
    {
      label: "打开行情页面",
      click: () => shell.openExternal(getStock(activeStockKey).quoteUrl)
    },
    { type: "separator" },
    {
      label: "退出",
      click: () => {
        app.isQuitting = true;
        app.quit();
      }
    }
  ]);
}

function updateTray(quote = getCachedQuote(activeStockKey)?.quote || null, error = null) {
  if (!tray) return;

  try {
    const stock = getStock(activeStockKey);
    if (quote) {
      const sign = quote.changePercent > 0 ? "+" : "";
      const staleMark = quote.stale ? "*" : "";
      tray.setTitle(`${quote.shortName || stock.shortName} ${formatPrice(quote.price)} ${sign}${formatPrice(quote.changePercent)}%${staleMark}`);
      tray.setToolTip(`${quote.name} ${quote.code}\n现价 ${formatPrice(quote.price)} ${quote.currency || stock.currency}\n涨跌幅 ${formatPercent(quote.changePercent)}\n数据源 ${quote.sourceLabel || "--"}${quote.stale ? "\n当前显示上次成功数据" : ""}`);
    } else {
      tray.setTitle(`${stock.code} --`);
      tray.setToolTip(error ? `行情更新失败：${error.message}` : "等待行情数据");
    }

    tray.setContextMenu(buildTrayMenu(quote, error));
  } catch (trayError) {
    writeLog("Failed to update tray", trayError);
  }
}

function createTray() {
  try {
    tray = new Tray(createTrayIcon());
    tray.setIgnoreDoubleClickEvents(true);
    updateTray();

    tray.on("click", () => {
      showMainWindow();
    });
  } catch (error) {
    tray = null;
    writeLog("Failed to create tray", error);
  }

  updateQuote({ force: true, stockKey: activeStockKey }).catch(() => {});
  quotePollTimer = setInterval(() => {
    updateQuote({ stockKey: activeStockKey }).catch(() => {});
  }, QUOTE_REFRESH_MS);
}

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow();
    return;
  }

  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1080,
    height: 720,
    minWidth: 880,
    minHeight: 620,
    title: "A Stock Monitor",
    backgroundColor: "#10131a",
    titleBarStyle: "hiddenInset",
    trafficLightPosition: { x: 18, y: 18 },
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });

  if (process.env.VITE_DEV_SERVER_URL) {
    mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL);
    mainWindow.webContents.openDevTools({ mode: "detach" });
  } else {
    mainWindow.loadFile(path.join(__dirname, "../dist/index.html"));
  }

  mainWindow.webContents.on("did-fail-load", (_event, errorCode, errorDescription, validatedURL) => {
    writeLog(`Window failed to load ${validatedURL}: ${errorCode} ${errorDescription}`);
  });

  mainWindow.webContents.on("render-process-gone", (_event, details) => {
    writeLog(`Renderer process gone: ${details.reason}`);
  });

  mainWindow.webContents.on("unresponsive", () => {
    writeLog("Window became unresponsive");
  });

  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  createWindow();
  createTray();
  writeLog("Application started");

  app.on("activate", () => {
    showMainWindow();
  });
}).catch((error) => {
  writeLog("Application failed during startup", error);
});

app.on("second-instance", () => {
  showMainWindow();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

app.on("before-quit", () => {
  app.isQuitting = true;
  if (quotePollTimer) clearInterval(quotePollTimer);
});

ipcMain.handle("stock:list", listStocks);
ipcMain.handle("stock:getActive", getActiveStockInfo);
ipcMain.handle("stock:setActive", (_event, key) => setActiveStock(key));
ipcMain.handle("quote:get", (_event, key) => updateQuote({ stockKey: key || activeStockKey }));
ipcMain.handle("quote:refresh", (_event, key) => updateQuote({ force: true, stockKey: key || activeStockKey }));

ipcMain.handle("quote:openSource", (_event, key) => {
  shell.openExternal(getStock(key || activeStockKey).quoteUrl);
});

ipcMain.handle("notify", (_event, payload) => {
  if (!Notification.isSupported()) return false;
  new Notification({
    title: payload.title || "A Stock Monitor",
    body: payload.body || ""
  }).show();
  return true;
});
