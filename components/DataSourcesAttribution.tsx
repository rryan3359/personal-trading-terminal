/**
 * components/DataSourcesAttribution.tsx — "資料來源與聲明" attribution
 * block (shared by the desktop StatusBar popover and the mobile menu
 * "關於" section).
 *
 * Three parts, exactly as specified by Ryan (2026-12-07): chart core,
 * market data sources, logo sources — plus one short disclaimer line.
 * Deliberately small and muted: this is a private single-user
 * terminal, so the attribution is a quiet footnote, not a footer.
 *
 * NOTE on the chart core: the reference screenshot lists "TradingView
 * Lightweight Charts", but this terminal renders with klinecharts, so
 * the attribution names klinecharts (and links to it). Do not change
 * this to TradingView — that would misattribute the chart library.
 * The market-data list is Ryan's target list; only Binance and Yahoo
 * are wired as live adapters today, the rest are not yet connected.
 */

export default function DataSourcesAttribution() {
  return (
    <div
      data-testid="data-sources-attribution"
      className="space-y-1.5 text-xs leading-relaxed text-tv-muted"
    >
      <p>
        <span className="text-tv-text-2">圖表核心：</span>
        <a
          href="https://klinecharts.com"
          target="_blank"
          rel="noreferrer"
          className="underline decoration-tv-border underline-offset-2 hover:text-tv-text-2"
        >
          klinecharts
        </a>
      </p>
      <p>
        <span className="text-tv-text-2">市場數據：</span>
        Bitget, Binance, OKX, Bybit, BingX, Kraken, Gate, Hyperliquid
        public APIs; TWSE, TPEx, TAIFEX; Yahoo Finance.
      </p>
      <p>
        <span className="text-tv-text-2">圖示：</span>
        Parqet, Financial Modeling Prep, CoinGecko, exchange icons
      </p>
      <p>行情為盤後／延遲資料，非即時報價，僅供參考，不構成投資建議。</p>
    </div>
  );
}
