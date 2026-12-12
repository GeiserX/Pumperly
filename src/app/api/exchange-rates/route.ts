import { NextResponse } from "next/server";
import { getExchangeRates } from "@/lib/exchange-rates";

export async function GET() {
  const data = await getExchangeRates();
  if (!data) {
    return NextResponse.json({ error: "Failed to fetch exchange rates" }, { status: 502 });
  }
  const cacheControl = data.stale ? "public, s-maxage=60" : "public, s-maxage=3600, stale-while-revalidate=86400";
  return NextResponse.json({ base: "EUR", ...data }, { headers: { "Cache-Control": cacheControl } });
}
