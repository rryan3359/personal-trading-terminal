import { NextRequest, NextResponse } from 'next/server';
import { fetchKlinesWithMeta } from '@/lib/datasources';
import { quoteFromDailyBars, quoteWindowStart } from '@/lib/stock-tickers';
import type { DataSourceId } from '@/lib/types';

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const source = (params.get('source') ?? '').toLowerCase();
  const raw = (params.get('symbols') ?? '').trim().toUpperCase();
  if (source !== 'yahoo' && source !== 'okx') {
    return NextResponse.json({ error: 'source must be yahoo or okx' }, { status: 400 });
  }
  const symbols = raw.split(',').map((symbol) => symbol.trim());
  if (!raw || symbols.length < 1 || symbols.length > 50 || symbols.some((symbol) => !/^\^?[A-Z0-9]{2,20}$/.test(symbol))) {
    return NextResponse.json({ error: 'symbols must contain 1..50 valid symbols' }, { status: 400 });
  }

  const settled = await Promise.allSettled(symbols.map(async (symbol) => {
    const { klines } = await fetchKlinesWithMeta({
      source: source as DataSourceId,
      symbol,
      interval: '1d',
      limit: 2,
      startTime: quoteWindowStart(),
    });
    const quote = quoteFromDailyBars(klines);
    return quote === null ? null : { symbol, price: quote.price, change: quote.change, changePct: quote.changePct };
  }));
  const quotes = settled.flatMap((result) =>
    result.status === 'fulfilled' && result.value !== null ? [result.value] : [],
  );
  return NextResponse.json({ source, quotes });
}
