import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: "Trading Terminal",
  description: "個人自用看盤終端 — Binance 加密貨幣即時 K 線",
};

// viewport-fit=cover: the layout viewport extends under the home
// indicator / notch, so env(safe-area-inset-*) reports real insets
// (34px bottom on Face ID iPhones) instead of 0. Without it the
// bottom bar's safe-area padding collapses to 8px and h-dvh can
// exceed the safe viewport, leaving the page scrollable and the
// capsules half under the home indicator (Ryan's real-iPhone report
// 2026-11-26). No userScalable/maximumScale change: pinch-zoom stays.
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className="h-full">
      <head>
        {/* Theme pre-paint (2026-12-10): set <html data-theme>
            before first paint so a light-theme (or light-system)
            user never flashes the black terminal. React takes over
            after hydration (page.tsx effect keeps the attribute in
            sync); this script only decides the first paint. No
            preference saved yet means 'system'. */}
        <script
          dangerouslySetInnerHTML={{
            __html: `(function(){try{var p=localStorage.getItem('ptt:theme-preference');var s=(p==='dark'||p==='light')?p:'system';var d=s==='system'?(window.matchMedia&&window.matchMedia('(prefers-color-scheme: light)').matches?'light':'dark'):s;document.documentElement.setAttribute('data-theme',d);}catch(e){}})();`,
          }}
        />
      </head>
      <body className="h-full bg-tv-app text-tv-text antialiased">
        {children}
      </body>
    </html>
  );
}
