import Link from "next/link";
import { CalendarDays, ChevronRight, Wallet } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { REVENUE_RANGES, type RevenueSummary } from "@/lib/revenue";
import { formatCurrency } from "@/lib/utils";
import { t } from "@/lib/i18n";

type Performer = { name: string; count: number; amount: number };

export default function DashboardRevenue({ summary, currency, language, showOrders, showBookings, topProducts = [], topServices = [], basePath = "/admin" }: { summary: RevenueSummary; currency: string; language: string; showOrders: boolean; showBookings: boolean; topProducts?: Performer[]; topServices?: Performer[]; basePath?: string }) {
  const max = Math.max(1, ...summary.buckets.map((bucket) => bucket.amount));
  return <Card id="revenue" className="scroll-mt-5">
    <CardHeader className="gap-4 sm:flex-row sm:items-center sm:justify-between">
      <div>
        <CardTitle className="flex items-center gap-2 text-base"><Wallet className="h-4 w-4 text-success" />{t(language, "Revenue performance", "आयको प्रदर्शन")}</CardTitle>
        <p className="mt-1 text-xs text-muted-foreground">{summary.from} – {summary.to} · {summary.paymentCount} {t(language, "recorded payments", "रेकर्ड गरिएका भुक्तानी")}</p>
      </div>
      <Link href={`${basePath}/revenue?${summary.custom ? `from=${summary.from}&to=${summary.to}` : `range=${summary.preset ?? "week"}`}`} className="inline-flex items-center text-sm font-medium text-primary-text hover:underline">
        {t(language, "Open payment statement", "भुक्तानी विवरण खोल्नुहोस्")} <ChevronRight className="ml-1 h-4 w-4" />
      </Link>
    </CardHeader>
    <CardContent className="space-y-4">
      <nav className="flex gap-2 overflow-x-auto pb-1" aria-label={t(language, "Reporting period", "रिपोर्ट अवधि")}>
        {REVENUE_RANGES.map((range) => <Link key={range.value} href={`${basePath}?range=${range.value}#revenue`} aria-current={!summary.custom && summary.preset === range.value ? "date" : undefined} className={`shrink-0 rounded-lg border px-3 py-1.5 text-xs font-medium ${!summary.custom && summary.preset === range.value ? "border-primary bg-primary text-primary-foreground" : "border-border bg-card text-muted-foreground hover:bg-muted"}`}>
          {t(language, range.label, range.labelNep)}
        </Link>)}
      </nav>
      <form action={basePath} method="get" className="flex flex-wrap items-end gap-2">
        <label className="grid gap-1 text-xs text-muted-foreground">{t(language, "From", "देखि")}<input type="date" name="from" defaultValue={summary.custom ? summary.from : undefined} className="h-9 rounded-lg border border-border bg-background px-2 text-sm text-foreground" /></label>
        <label className="grid gap-1 text-xs text-muted-foreground">{t(language, "To", "सम्म")}<input type="date" name="to" defaultValue={summary.custom ? summary.to : undefined} className="h-9 rounded-lg border border-border bg-background px-2 text-sm text-foreground" /></label>
        <button className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-primary px-3 text-xs font-semibold text-primary-foreground"><CalendarDays className="h-3.5 w-3.5" />{t(language, "Apply dates", "मिति लागू गर्नुहोस्")}</button>
      </form>
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.5fr)_minmax(220px,0.8fr)]">
        <div className="rounded-xl border border-border p-4">
          <div className="mb-4 flex items-end justify-between gap-4"><div><p className="text-xs text-muted-foreground">{t(language, "Collected revenue", "संकलित आय")}</p><p className="mt-1 text-2xl font-semibold text-foreground">{formatCurrency(summary.total, currency)}</p></div><span className="text-xs text-muted-foreground">{t(language, "Paid transactions only", "भुक्तानी भएका कारोबार मात्र")}</span></div>
          {summary.buckets.length === 0 || summary.paymentCount === 0 ? <p className="rounded-lg border border-dashed border-border p-6 text-center text-sm text-muted-foreground">{t(language, "No recorded payments in this period.", "यस अवधिमा रेकर्ड गरिएको भुक्तानी छैन।")}</p> : <div className="flex h-36 items-end gap-1.5" role="img" aria-label={t(language, "Revenue by reporting period", "अवधिअनुसार आय")}>
            {summary.buckets.map((bucket) => <div key={bucket.key} title={`${bucket.label}: ${formatCurrency(bucket.amount, currency)}`} className="flex min-w-0 flex-1 flex-col items-center justify-end gap-1">
              <span className="text-[10px] text-muted-foreground">{bucket.amount > 0 ? formatCurrency(bucket.amount, currency) : ""}</span>
              <span className="w-full max-w-10 rounded-t bg-primary/80" style={{ height: `${Math.max(bucket.amount > 0 ? 8 : 2, bucket.amount / max * 88)}px` }} />
              <span className="w-full truncate text-center text-[9px] text-muted-foreground">{bucket.label}</span>
            </div>)}
          </div>}
        </div>
        <div className="grid grid-cols-2 gap-3">
          {showOrders && <div className="rounded-xl border border-border p-4"><p className="text-xs text-muted-foreground">{t(language, "Orders & sales", "अर्डर र बिक्री")}</p><p className="mt-2 text-lg font-semibold">{formatCurrency(summary.orderRevenue, currency)}</p></div>}
          {showBookings && <div className="rounded-xl border border-border p-4"><p className="text-xs text-muted-foreground">{t(language, "Bookings", "बुकिङ")}</p><p className="mt-2 text-lg font-semibold">{formatCurrency(summary.bookingRevenue, currency)}</p></div>}
          <div className="rounded-xl border border-border p-4"><p className="text-xs text-muted-foreground">{t(language, "Average payment", "औसत भुक्तानी")}</p><p className="mt-2 text-lg font-semibold">{formatCurrency(summary.average, currency)}</p></div>
          <div className="rounded-xl border border-border p-4"><p className="text-xs text-muted-foreground">{t(language, "Payments", "भुक्तानी")}</p><p className="mt-2 text-lg font-semibold">{summary.paymentCount}</p></div>
        </div>
      </div>
      {(showOrders && topProducts.length > 0 || showBookings && topServices.length > 0) && <div className="grid gap-4 md:grid-cols-2">
        {showOrders && topProducts.length > 0 && <div className="rounded-xl border border-border p-4"><h4 className="mb-3 text-sm font-semibold">{t(language, "Best-selling products", "धेरै बिक्री भएका उत्पादन")}</h4><ol className="space-y-2">{topProducts.map((item, index) => <li key={`${item.name}-${index}`} className="flex items-center justify-between gap-3 text-sm"><span className="min-w-0 truncate"><span className="mr-2 text-xs text-muted-foreground">{index + 1}.</span>{item.name}</span><span className="shrink-0 text-xs text-muted-foreground">{item.count} · {formatCurrency(item.amount, currency)}</span></li>)}</ol></div>}
        {showBookings && topServices.length > 0 && <div className="rounded-xl border border-border p-4"><h4 className="mb-3 text-sm font-semibold">{t(language, "Most-booked services", "धेरै बुक भएका सेवाहरू")}</h4><ol className="space-y-2">{topServices.map((item, index) => <li key={`${item.name}-${index}`} className="flex items-center justify-between gap-3 text-sm"><span className="min-w-0 truncate"><span className="mr-2 text-xs text-muted-foreground">{index + 1}.</span>{item.name}</span><span className="shrink-0 text-xs text-muted-foreground">{item.count} {t(language, "completed", "सम्पन्न")}</span></li>)}</ol></div>}
      </div>}
    </CardContent>
  </Card>;
}
