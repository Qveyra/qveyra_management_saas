"use client";

import * as React from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useToast } from "@/components/ui/toast";
import { formatCurrency } from "@/lib/utils";
import { CheckCircle2, Clock, LogOut, Minus, Plus, RefreshCw, ShieldCheck, ShoppingBag } from "lucide-react";

interface Restaurant { id: string; name: string; slug: string; description: string | null; currency: string; phone: string | null; address: string | null; language: string }
interface Variant { id: string; name: string; price: string; discountPercent?: number | null; isAvailable?: boolean }
interface Item { id: string; name: string; description: string | null; price: string; discountPercent?: number | null; imageUrl: string | null; priceOnRequest: boolean; isAvailable: boolean; isBestSeller?: boolean; variants?: Variant[] }
interface Category { id: string; name: string; menuItems: Item[] }
interface Plan { id: string; name: string; price: string; durationMinutes: number; isActive: boolean }
interface Service { id: string; name: string; description: string | null; price: string; capacity: number; slotDurationMinutes: number; openingMinutes: number; closingMinutes: number; isBookable: boolean; plans?: Plan[] }
interface Props { restaurant: Restaurant; categories: Category[]; services: Service[]; orderingEnabled: boolean; bookingEnabled: boolean; today: string }

type CartLine = { menuItemId: string; variantId?: string | null; quantity: number };
interface RemoteOrder {
  id: string;
  orderNumber: number;
  status: string;
  total: number;
  deliveryAddress: string | null;
  notes: string | null;
  createdAt: string;
  statusChangedAt: string;
  orderItems: { menuItemName: string; variantName: string | null; quantity: number }[];
}

function discountedPrice(price: string, discountPercent?: number | null): number {
  const base = Number(price);
  if (!Number.isFinite(base)) return 0;
  const discount = Number(discountPercent ?? 0);
  return discount > 0 ? Math.round(base * (1 - discount / 100) * 100) / 100 : base;
}

function formatMinutes(minutes: number) {
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

export default function RemoteCustomerClient({ restaurant, categories, services, orderingEnabled, bookingEnabled, today }: Props) {
  const { toast } = useToast();
  const storageKey = `menuqr_remote_customer:${restaurant.slug}`;
  const [phone, setPhone] = React.useState("");
  const [code, setCode] = React.useState("");
  const [challengeSent, setChallengeSent] = React.useState(false);
  const [verificationToken, setVerificationToken] = React.useState("");
  const [customerName, setCustomerName] = React.useState("");
  const [customerPhone, setCustomerPhone] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [restoring, setRestoring] = React.useState(true);
  const [cart, setCart] = React.useState<Record<string, CartLine>>({});
  const [deliveryAddress, setDeliveryAddress] = React.useState("");
  const [orderNotes, setOrderNotes] = React.useState("");
  const [orderConfirmed, setOrderConfirmed] = React.useState<number | null>(null);
  const [selectedService, setSelectedService] = React.useState<Service | null>(null);
  const [selectedPlanId, setSelectedPlanId] = React.useState<string>("");
  const [bookingDate, setBookingDate] = React.useState(today);
  const [startTime, setStartTime] = React.useState("10:00");
  const [guests, setGuests] = React.useState(1);
  const [bookingNote, setBookingNote] = React.useState("");
  const [bookingConfirmed, setBookingConfirmed] = React.useState<string | null>(null);
  const [remoteOrders, setRemoteOrders] = React.useState<RemoteOrder[]>([]);
  const [ordersLoading, setOrdersLoading] = React.useState(false);
  const orderRequestIdRef = React.useRef<string | null>(null);
  const bookingKeyRef = React.useRef<string | null>(null);

  const clearVerification = React.useCallback(() => {
    setVerificationToken("");
    setCustomerName("");
    setCustomerPhone("");
    setRemoteOrders([]);
    setChallengeSent(false);
    setCode("");
    try { window.sessionStorage.removeItem(storageKey); } catch { /* storage disabled */ }
  }, [storageKey]);

  const loadOrders = React.useCallback(async (token: string) => {
    if (!token) return;
    setOrdersLoading(true);
    try {
      const qs = new URLSearchParams({ slug: restaurant.slug, verificationToken: token });
      const res = await fetch(`/api/customer/remote/orders?${qs.toString()}`, { cache: "no-store" });
      if (res.status === 401) { clearVerification(); return; }
      if (res.ok) {
        const data = await res.json();
        setRemoteOrders(data.orders ?? []);
      }
    } catch { /* status polling is best-effort */ }
    finally { setOrdersLoading(false); }
  }, [restaurant.slug, clearVerification]);

  React.useEffect(() => {
    if (!verificationToken) return;
    let active = true;
    void Promise.resolve().then(() => {
      if (active) void loadOrders(verificationToken);
    });
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void loadOrders(verificationToken);
    }, 20_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [verificationToken, loadOrders]);

  React.useEffect(() => {
    let active = true;
    (async () => {
      try {
        const raw = window.sessionStorage.getItem(storageKey);
        if (raw) {
          const saved = JSON.parse(raw) as { token?: string };
          if (saved.token) {
            const res = await fetch(`/api/customer/identity/me?slug=${encodeURIComponent(restaurant.slug)}&token=${encodeURIComponent(saved.token)}`, { cache: "no-store" });
            if (res.ok) {
              const data = await res.json();
              if (active) {
                setVerificationToken(data.verificationToken);
                setCustomerName(data.customerName);
                setCustomerPhone(data.customerPhone);
                setPhone(data.customerPhone || "");
                if (data.customerAddress) setDeliveryAddress(data.customerAddress);
              }
            } else {
              window.sessionStorage.removeItem(storageKey);
            }
          }
        }
      } catch {
        try { window.sessionStorage.removeItem(storageKey); } catch { /* ignore */ }
      } finally {
        if (active) setRestoring(false);
      }
    })();
    return () => { active = false; };
  }, [restaurant.slug, storageKey]);

  const storeVerification = (data: { verificationToken: string; customerName: string; customerPhone?: string; customerAddress?: string | null }) => {
    setVerificationToken(data.verificationToken);
    setCustomerName(data.customerName);
    setCustomerPhone(data.customerPhone || phone);
    setPhone(data.customerPhone || phone);
    if (data.customerAddress) setDeliveryAddress(data.customerAddress);
    try {
      window.sessionStorage.setItem(storageKey, JSON.stringify({
        token: data.verificationToken,
        name: data.customerName,
        phone: data.customerPhone || phone,
        savedAt: Date.now(),
      }));
    } catch { /* storage disabled */ }
  };

  const requestCode = async () => {
    setBusy(true);
    try {
      const res = await fetch("/api/customer/identity/request", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ slug: restaurant.slug, phone }) });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Could not send verification code");
      if (data.verificationToken) {
        // Lookup mode (no SMS provider configured): the registered number was
        // matched against the business's customer list and is now verified.
        storeVerification(data);
        setChallengeSent(false);
        toast({ title: `Verified as ${data.customerName}`, variant: "success" });
        return;
      }
      if (data.mode === "lookup" && data.registered === false) {
        setChallengeSent(false);
        toast({
          title: "Number not registered",
          description: "Ask the business to add your name and mobile number first, then try again.",
          variant: "destructive",
        });
        return;
      }
      setChallengeSent(true);
      if (data.developmentCode) {
        setCode(data.developmentCode);
        toast({ title: `Development OTP: ${data.developmentCode}`, variant: "success" });
      } else {
        toast({ title: "If this number is registered with the business, a code has been sent.", variant: "success" });
      }
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : "Could not send verification code", variant: "destructive" });
    } finally { setBusy(false); }
  };

  const verify = async () => {
    setBusy(true);
    try {
      const res = await fetch("/api/customer/identity/verify", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ slug: restaurant.slug, phone, code }) });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Verification failed");
      storeVerification(data);
      toast({ title: `Verified as ${data.customerName}`, variant: "success" });
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : "Verification failed", variant: "destructive" });
    } finally { setBusy(false); }
  };

  const cartKey = (menuItemId: string, variantId?: string | null) => `${menuItemId}::${variantId ?? ""}`;

  const changeCart = (menuItemId: string, variantId: string | null | undefined, delta: number) => {
    const key = cartKey(menuItemId, variantId);
    setCart((prev) => {
      const next = { ...prev };
      const quantity = (next[key]?.quantity ?? 0) + delta;
      if (quantity <= 0) delete next[key];
      else next[key] = { menuItemId, variantId: variantId ?? null, quantity: Math.min(100, quantity) };
      return next;
    });
    orderRequestIdRef.current = null;
    setOrderConfirmed(null);
  };

  const itemPrice = (item: Item, variant?: Variant | null) =>
    variant ? discountedPrice(variant.price, variant.discountPercent) : discountedPrice(item.price, item.discountPercent);

  const cartEntries = Object.entries(cart)
    .map(([key, line]) => {
      const item = categories.flatMap((c) => c.menuItems).find((i) => i.id === line.menuItemId);
      if (!item) return null;
      const variant = item.variants?.find((v) => v.id === line.variantId);
      return { key, line, item, variant, unitPrice: itemPrice(item, variant) };
    })
    .filter((entry): entry is NonNullable<typeof entry> => entry !== null);

  const cartCount = cartEntries.reduce((sum, entry) => sum + entry.line.quantity, 0);
  const cartTotal = Math.round(cartEntries.reduce((sum, entry) => sum + entry.unitPrice * entry.line.quantity, 0) * 100) / 100;

  const submitOrder = async () => {
    if (!cartEntries.length || !verificationToken) return;
    setBusy(true);
    try {
      if (!orderRequestIdRef.current) orderRequestIdRef.current = crypto.randomUUID();
      const res = await fetch("/api/customer/remote/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          slug: restaurant.slug,
          verificationToken,
          deliveryAddress,
          notes: orderNotes,
          clientRequestId: orderRequestIdRef.current,
          items: cartEntries.map(({ line }) => ({
            menuItemId: line.menuItemId,
            variantId: line.variantId ?? undefined,
            quantity: line.quantity,
            isSpicy: false,
            note: "",
          })),
        }),
      });
      const data = await res.json();
      if (res.status === 401) { clearVerification(); throw new Error("Your verification expired. Please verify again."); }
      if (!res.ok) throw new Error(data.error || "Could not place order");
      setOrderConfirmed(data.orderNumber);
      setCart({});
      orderRequestIdRef.current = null;
      setOrderNotes("");
      void loadOrders(verificationToken);
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : "Could not place order", variant: "destructive" });
    } finally { setBusy(false); }
  };

  const submitBooking = async () => {
    if (!selectedService || !verificationToken) return;
    const [hours, minutes] = startTime.split(":").map(Number);
    if (!Number.isFinite(hours) || !Number.isFinite(minutes)) return;
    setBusy(true);
    try {
      const key = `${selectedService.id}:${bookingDate}:${startTime}:${guests}:${selectedPlanId}`;
      if (bookingKeyRef.current !== key) bookingKeyRef.current = key;
      const plan = selectedService.plans?.find((p) => p.id === selectedPlanId && p.isActive);
      const res = await fetch("/api/customer/remote/bookings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          slug: restaurant.slug,
          verificationToken,
          serviceId: selectedService.id,
          bookingDate,
          startMinutes: hours * 60 + minutes,
          durationMinutes: plan?.durationMinutes ?? selectedService.slotDurationMinutes,
          guests,
          note: bookingNote,
          planId: plan?.id,
          idempotencyKey: bookingKeyRef.current,
        }),
      });
      const data = await res.json();
      if (res.status === 401) { clearVerification(); throw new Error("Your verification expired. Please verify again."); }
      if (!res.ok) throw new Error(data.error || "Could not request booking");
      setBookingConfirmed(data.id);
      bookingKeyRef.current = null;
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : "Could not request booking", variant: "destructive" });
    } finally { setBusy(false); }
  };

  const activePlans = selectedService?.plans?.filter((p) => p.isActive) ?? [];

  return (
    <main className="min-h-screen bg-background text-foreground pb-16">
      <div className="menu-hero-gradient border-b">
        <div className="max-w-5xl mx-auto px-4 py-8">
          <p className="text-xs uppercase tracking-widest text-primary-text font-semibold">Customer catalogue</p>
          <h1 className="text-3xl font-bold mt-1">{restaurant.name}</h1>
          {restaurant.description && <p className="text-sm text-muted-foreground mt-2">{restaurant.description}</p>}
          {restaurant.address && <p className="text-sm text-muted-foreground mt-2">{restaurant.address}</p>}
        </div>
      </div>
      <div className="max-w-5xl mx-auto px-4 py-6 space-y-6">
        <section className="rounded-2xl border bg-card p-5">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="font-semibold flex items-center gap-2"><ShieldCheck className="w-4 h-4 text-primary-text" /> Verify registered customer</h2>
              <p className="text-xs text-muted-foreground mt-1">
                Enter the mobile number registered with {restaurant.name}. Names can repeat, numbers cannot.
                {!verificationToken && " Not registered? Ask the business to save your name and number."}
              </p>
            </div>
            {verificationToken && (
              <Button size="sm" variant="outline" onClick={clearVerification}><LogOut className="w-3.5 h-3.5 mr-1" />Sign out</Button>
            )}
          </div>
          {restoring ? (
            <p className="mt-3 text-sm text-muted-foreground">Checking verification…</p>
          ) : !verificationToken ? (
            <div className="mt-3 grid sm:grid-cols-[1fr_auto] gap-2">
              <Input type="tel" inputMode="tel" placeholder="Registered mobile number" value={phone} onChange={(e) => setPhone(e.target.value)} disabled={busy} />
              {!challengeSent ? (
                <Button onClick={() => void requestCode()} disabled={busy || phone.trim().length < 7}>{busy ? "Sending…" : "Send code"}</Button>
              ) : (
                <div className="flex gap-2">
                  <Input inputMode="numeric" maxLength={6} placeholder="6-digit code" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} disabled={busy} />
                  <Button onClick={() => void verify()} disabled={busy || code.length !== 6}>Verify</Button>
                </div>
              )}
              {challengeSent && (
                <button type="button" className="text-xs text-muted-foreground underline sm:col-span-2 text-left" onClick={() => { setChallengeSent(false); setCode(""); }}>
                  Use a different number
                </button>
              )}
            </div>
          ) : (
            <p className="mt-3 text-sm text-emerald-700 flex items-center gap-1.5 font-medium">
              <CheckCircle2 className="w-4 h-4" /> Verified as {customerName} · {customerPhone}. Remote actions are available.
            </p>
          )}
        </section>

        {categories.map((category) => (
          <section key={category.id} className="space-y-3">
            <h2 className="text-xl font-bold">{category.name}</h2>
            <div className="grid sm:grid-cols-2 gap-3">
              {category.menuItems.filter((item) => item.isAvailable).map((item) => {
                const variants = (item.variants ?? []).filter((v) => v.isAvailable !== false);
                return (
                  <article key={item.id} className="rounded-2xl border bg-card p-4 flex gap-3">
                    {item.imageUrl && <img src={item.imageUrl} alt="" className="w-20 h-20 object-cover rounded-xl shrink-0" />}
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <p className="font-semibold">{item.name}</p>
                        {item.isBestSeller && (
                          <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-[#FEF3C7] text-[#B45309]">★ Best Seller</span>
                        )}
                      </div>
                      {item.description && <p className="text-sm text-muted-foreground mt-1">{item.description}</p>}
                      <p className="mt-2 font-medium">
                        {item.priceOnRequest ? "Price on request" : variants.length ? `From ${formatCurrency(Math.min(...variants.map((v) => itemPrice(item, v))), restaurant.currency)}` : formatCurrency(itemPrice(item), restaurant.currency)}
                      </p>
                      {orderingEnabled && verificationToken && !item.priceOnRequest && (
                        variants.length ? (
                          <div className="mt-3 space-y-1.5">
                            {variants.map((variant) => {
                              const key = cartKey(item.id, variant.id);
                              const qty = cart[key]?.quantity ?? 0;
                              return (
                                <div key={variant.id} className="flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-sm">
                                  <span className="truncate">{variant.name} · {formatCurrency(itemPrice(item, variant), restaurant.currency)}</span>
                                  {qty > 0 ? (
                                    <span className="inline-flex items-center gap-2">
                                      <Button size="icon" variant="outline" className="h-7 w-7" onClick={() => changeCart(item.id, variant.id, -1)} aria-label={`Remove ${variant.name}`}><Minus className="w-3.5 h-3.5" /></Button>
                                      <span className="font-semibold min-w-4 text-center">{qty}</span>
                                      <Button size="icon" variant="outline" className="h-7 w-7" onClick={() => changeCart(item.id, variant.id, 1)} aria-label={`Add ${variant.name}`}><Plus className="w-3.5 h-3.5" /></Button>
                                    </span>
                                  ) : (
                                    <Button size="sm" variant="outline" onClick={() => changeCart(item.id, variant.id, 1)}>Add</Button>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        ) : (
                          <div className="mt-3 flex items-center gap-2">
                            {(cart[cartKey(item.id, null)]?.quantity ?? 0) > 0 && (
                              <span className="inline-flex items-center gap-2">
                                <Button size="icon" variant="outline" className="h-8 w-8" onClick={() => changeCart(item.id, null, -1)} aria-label={`Remove ${item.name}`}><Minus className="w-3.5 h-3.5" /></Button>
                                <span className="font-semibold min-w-4 text-center">{cart[cartKey(item.id, null)]?.quantity}</span>
                              </span>
                            )}
                            <Button size="sm" onClick={() => changeCart(item.id, null, 1)}><Plus className="w-3.5 h-3.5 mr-1" />Add</Button>
                          </div>
                        )
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          </section>
        ))}

        {orderingEnabled && verificationToken && (
          <section className="rounded-2xl border bg-card p-5">
            <h2 className="font-semibold flex items-center gap-2"><ShoppingBag className="w-4 h-4 text-primary-text" /> Remote order · {cartCount} items</h2>
            {cartEntries.length > 0 && (
              <div className="mt-3 divide-y rounded-xl border px-3 text-sm">
                {cartEntries.map(({ key, line, item, variant, unitPrice }) => (
                  <div key={key} className="py-2 flex items-center justify-between gap-2">
                    <span className="min-w-0 truncate">{item.name}{variant ? ` (${variant.name})` : ""} ×{line.quantity}</span>
                    <span className="inline-flex items-center gap-2 shrink-0">
                      <span>{formatCurrency(unitPrice * line.quantity, restaurant.currency)}</span>
                      <Button size="icon" variant="ghost" className="h-7 w-7" onClick={() => changeCart(line.menuItemId, line.variantId, -line.quantity)} aria-label="Remove item"><Minus className="w-3.5 h-3.5" /></Button>
                    </span>
                  </div>
                ))}
                <div className="py-2 flex justify-between font-semibold"><span>Total</span><span>{formatCurrency(cartTotal, restaurant.currency)}</span></div>
              </div>
            )}
            {orderConfirmed !== null ? (
              <p className="mt-3 text-emerald-700 font-medium">Order #{orderConfirmed} confirmed for {customerName} ({customerPhone}).</p>
            ) : (
              <div className="mt-3 space-y-2">
                <Input placeholder="Delivery address (optional)" value={deliveryAddress} onChange={(e) => setDeliveryAddress(e.target.value)} maxLength={500} />
                <Input placeholder="Order notes (optional)" value={orderNotes} onChange={(e) => setOrderNotes(e.target.value)} maxLength={500} />
                <Button disabled={busy || cartCount === 0} onClick={() => void submitOrder()}>{busy ? "Submitting…" : "Place remote order"}</Button>
              </div>
            )}
          </section>
        )}

        {verificationToken && (
          <section className="rounded-2xl border bg-card p-5 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <h2 className="font-semibold flex items-center gap-2"><Clock className="w-4 h-4 text-primary-text" /> My orders</h2>
              <button
                type="button"
                onClick={() => void loadOrders(verificationToken)}
                disabled={ordersLoading}
                className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${ordersLoading ? "animate-spin" : ""}`} /> Refresh
              </button>
            </div>
            {remoteOrders.length === 0 ? (
              <p className="text-sm text-muted-foreground">No remote orders yet.</p>
            ) : (
              <div className="space-y-2">
                {remoteOrders.map((order) => (
                  <div key={order.id} className="rounded-xl border px-3 py-2.5 text-sm">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold">Order #{order.orderNumber}</span>
                      <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-muted text-foreground">{order.status}</span>
                    </div>
                    <p className="text-xs text-muted-foreground mt-1">
                      {order.orderItems.map((li) => `${li.menuItemName}${li.variantName ? ` (${li.variantName})` : ""} ×${li.quantity}`).join(", ")}
                    </p>
                    <div className="flex flex-wrap items-center justify-between gap-2 mt-1.5 text-xs text-muted-foreground">
                      <span>{new Date(order.createdAt).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kathmandu" })}</span>
                      <span className="font-semibold text-foreground">{formatCurrency(order.total, restaurant.currency)}</span>
                    </div>
                    {order.deliveryAddress && <p className="text-xs text-muted-foreground mt-1">Deliver to: {order.deliveryAddress}</p>}
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        {bookingEnabled && verificationToken && (
          <section className="space-y-3">
            <h2 className="text-xl font-bold">Book a service</h2>
            {bookingConfirmed ? (
              <p className="rounded-xl border bg-card p-4 text-emerald-700">Booking confirmed for {customerName} ({customerPhone}). Reference: {bookingConfirmed}.</p>
            ) : (
              <div className="grid sm:grid-cols-2 gap-3">
                {services.filter((service) => service.isBookable).map((service) => (
                  <button
                    key={service.id}
                    type="button"
                    onClick={() => { setSelectedService(service); setSelectedPlanId(""); setBookingConfirmed(null); }}
                    className={`text-left rounded-2xl border p-4 bg-card ${selectedService?.id === service.id ? "ring-2 ring-primary" : ""}`}
                  >
                    <p className="font-semibold">{service.name}</p>
                    {service.description && <p className="text-sm text-muted-foreground mt-1">{service.description}</p>}
                    <p className="mt-2 text-sm">
                      {formatCurrency(Number(service.price), restaurant.currency)} · {formatMinutes(service.openingMinutes)}–{formatMinutes(service.closingMinutes)} · {service.slotDurationMinutes} min
                    </p>
                  </button>
                ))}
                {selectedService && (
                  <div className="sm:col-span-2 rounded-2xl border bg-card p-4 grid sm:grid-cols-3 gap-3">
                    {activePlans.length > 0 && (
                      <label className="text-sm sm:col-span-3">Membership plan
                        <select
                          className="mt-1 w-full rounded-lg border border-input bg-background px-3 py-2 text-sm"
                          value={selectedPlanId}
                          onChange={(e) => setSelectedPlanId(e.target.value)}
                        >
                          <option value="">Standard ({selectedService.slotDurationMinutes} min)</option>
                          {activePlans.map((plan) => (
                            <option key={plan.id} value={plan.id}>{plan.name} · {formatCurrency(Number(plan.price), restaurant.currency)} · {plan.durationMinutes} min</option>
                          ))}
                        </select>
                      </label>
                    )}
                    <label className="text-sm">Date<Input type="date" value={bookingDate} onChange={(e) => setBookingDate(e.target.value)} /></label>
                    <label className="text-sm">Time<Input type="time" value={startTime} onChange={(e) => setStartTime(e.target.value)} /></label>
                    <label className="text-sm">Guests<Input type="number" min={1} max={selectedService.capacity} value={guests} onChange={(e) => setGuests(Number(e.target.value))} /></label>
                    <label className="text-sm sm:col-span-3">Note (optional)<Input value={bookingNote} maxLength={500} onChange={(e) => setBookingNote(e.target.value)} /></label>
                    <Button className="sm:col-span-3" disabled={busy} onClick={() => void submitBooking()}>{busy ? "Submitting…" : "Confirm booking"}</Button>
                  </div>
                )}
              </div>
            )}
          </section>
        )}
      </div>
    </main>
  );
}
