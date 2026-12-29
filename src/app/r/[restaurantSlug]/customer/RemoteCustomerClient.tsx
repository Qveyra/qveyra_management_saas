"use client";

import * as React from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useToast } from "@/components/ui/toast";
import { formatCurrency } from "@/lib/utils";

interface Restaurant { id: string; name: string; slug: string; description: string | null; currency: string; phone: string | null; address: string | null; language: string }
interface Item { id: string; name: string; description: string | null; price: string; imageUrl: string | null; priceOnRequest: boolean; isAvailable: boolean; variants?: { id: string; name: string; price: string }[] }
interface Category { id: string; name: string; menuItems: Item[] }
interface Service { id: string; name: string; description: string | null; price: string; capacity: number; slotDurationMinutes: number; openingMinutes: number; closingMinutes: number; isBookable: boolean; plans?: { id: string; name: string; price: string; durationMinutes: number; isActive: boolean }[] }
interface Props { restaurant: Restaurant; categories: Category[]; services: Service[]; orderingEnabled: boolean; bookingEnabled: boolean }

export default function RemoteCustomerClient({ restaurant, categories, services, orderingEnabled, bookingEnabled }: Props) {
  const { toast } = useToast();
  const [phone, setPhone] = React.useState("");
  const [code, setCode] = React.useState("");
  const [challengeSent, setChallengeSent] = React.useState(false);
  const [verificationToken, setVerificationToken] = React.useState("");
  const [customerName, setCustomerName] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [cart, setCart] = React.useState<Record<string, number>>({});
  const [deliveryAddress, setDeliveryAddress] = React.useState("");
  const [orderConfirmed, setOrderConfirmed] = React.useState<number | null>(null);
  const [selectedService, setSelectedService] = React.useState<Service | null>(null);
  const [bookingDate, setBookingDate] = React.useState(() => new Date().toISOString().slice(0, 10));
  const [startTime, setStartTime] = React.useState("10:00");
  const [guests, setGuests] = React.useState(1);
  const [bookingConfirmed, setBookingConfirmed] = React.useState<string | null>(null);

  const requestCode = async () => {
    setBusy(true);
    try {
      const res = await fetch("/api/customer/identity/request", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ slug: restaurant.slug, phone }) });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Could not send verification code");
      setChallengeSent(true);
      if (data.developmentCode) toast({ title: `Development OTP: ${data.developmentCode}`, variant: "success" });
      else toast({ title: "Verification code sent", variant: "success" });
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
      setVerificationToken(data.verificationToken);
      setCustomerName(data.customerName);
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : "Verification failed", variant: "destructive" });
    } finally { setBusy(false); }
  };

  const submitOrder = async () => {
    const items = Object.entries(cart).filter(([, quantity]) => quantity > 0).map(([menuItemId, quantity]) => ({ menuItemId, quantity, isSpicy: false, note: "" }));
    if (!items.length) return;
    setBusy(true);
    try {
      const res = await fetch("/api/customer/remote/orders", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ slug: restaurant.slug, verificationToken, deliveryAddress, clientRequestId: crypto.randomUUID(), items }) });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Could not place order");
      setOrderConfirmed(data.orderNumber);
      setCart({});
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : "Could not place order", variant: "destructive" });
    } finally { setBusy(false); }
  };

  const submitBooking = async () => {
    if (!selectedService) return;
    const [hours, minutes] = startTime.split(":").map(Number);
    setBusy(true);
    try {
      const res = await fetch("/api/customer/remote/bookings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
        slug: restaurant.slug,
        verificationToken,
        serviceId: selectedService.id,
        bookingDate,
        startMinutes: hours * 60 + minutes,
        durationMinutes: selectedService.slotDurationMinutes,
        guests,
      }) });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Could not request booking");
      setBookingConfirmed(data.id);
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : "Could not request booking", variant: "destructive" });
    } finally { setBusy(false); }
  };

  const cartCount = Object.values(cart).reduce((sum, quantity) => sum + quantity, 0);

  return (
    <main className="min-h-screen bg-background text-foreground pb-16">
      <div className="border-b bg-card">
        <div className="max-w-5xl mx-auto px-4 py-8">
          <p className="text-xs uppercase tracking-widest text-primary-text font-semibold">Customer catalogue</p>
          <h1 className="text-3xl font-bold mt-1">{restaurant.name}</h1>
          {restaurant.description && <p className="text-sm text-muted-foreground mt-2">{restaurant.description}</p>}
          {restaurant.address && <p className="text-sm text-muted-foreground mt-2">{restaurant.address}</p>}
        </div>
      </div>
      <div className="max-w-5xl mx-auto px-4 py-6 space-y-6">
        <section className="rounded-2xl border bg-card p-5">
          <h2 className="font-semibold">Verify registered customer</h2>
          {!verificationToken ? <div className="mt-3 grid sm:grid-cols-[1fr_auto] gap-2">
            <Input type="tel" placeholder="Registered mobile number" value={phone} onChange={(e) => setPhone(e.target.value)} disabled={busy} />
            {!challengeSent ? <Button onClick={() => void requestCode()} disabled={busy || phone.length < 7}>{busy ? "Sending…" : "Send code"}</Button> : <div className="flex gap-2"><Input inputMode="numeric" maxLength={6} placeholder="6-digit code" value={code} onChange={(e) => setCode(e.target.value)} /><Button onClick={() => void verify()} disabled={busy || code.length !== 6}>Verify</Button></div>}
          </div> : <p className="mt-3 text-sm text-emerald-700">Verified as {customerName}. Remote actions are available.</p>}
        </section>

        {categories.map((category) => <section key={category.id} className="space-y-3">
          <h2 className="text-xl font-bold">{category.name}</h2>
          <div className="grid sm:grid-cols-2 gap-3">
            {category.menuItems.filter((item) => item.isAvailable).map((item) => <article key={item.id} className="rounded-2xl border bg-card p-4 flex gap-3">
              {item.imageUrl && <img src={item.imageUrl} alt="" className="w-20 h-20 object-cover rounded-xl" />}
              <div className="flex-1 min-w-0"><p className="font-semibold">{item.name}</p>{item.description && <p className="text-sm text-muted-foreground mt-1">{item.description}</p>}<p className="mt-2 font-medium">{item.priceOnRequest ? "Price on request" : formatCurrency(Number(item.price), restaurant.currency)}</p>
                {orderingEnabled && verificationToken && !item.priceOnRequest && <Button size="sm" className="mt-3" onClick={() => setCart((prev) => ({ ...prev, [item.id]: (prev[item.id] ?? 0) + 1 }))}>Add</Button>}
              </div>
            </article>)}
          </div>
        </section>)}

        {orderingEnabled && verificationToken && <section className="rounded-2xl border bg-card p-5">
          <h2 className="font-semibold">Remote order · {cartCount} items</h2>
          {orderConfirmed !== null ? <p className="mt-3 text-emerald-700">Order #{orderConfirmed} confirmed.</p> : <>
            <Input className="mt-3" placeholder="Delivery address (optional)" value={deliveryAddress} onChange={(e) => setDeliveryAddress(e.target.value)} />
            <Button className="mt-3" disabled={busy || cartCount === 0} onClick={() => void submitOrder()}>{busy ? "Submitting…" : "Place remote order"}</Button>
          </>}
        </section>}

        {bookingEnabled && verificationToken && <section className="space-y-3">
          <h2 className="text-xl font-bold">Book a service</h2>
          {bookingConfirmed ? <p className="rounded-xl border bg-card p-4 text-emerald-700">Booking {bookingConfirmed} confirmed.</p> : <div className="grid sm:grid-cols-2 gap-3">
            {services.filter((service) => service.isBookable).map((service) => <button key={service.id} type="button" onClick={() => setSelectedService(service)} className={`text-left rounded-2xl border p-4 bg-card ${selectedService?.id === service.id ? "ring-2 ring-primary" : ""}`}>
              <p className="font-semibold">{service.name}</p>{service.description && <p className="text-sm text-muted-foreground mt-1">{service.description}</p>}<p className="mt-2 text-sm">{formatCurrency(Number(service.price), restaurant.currency)}</p>
            </button>)}
            {selectedService && <div className="sm:col-span-2 rounded-2xl border bg-card p-4 grid sm:grid-cols-3 gap-3">
              <label className="text-sm">Date<Input type="date" value={bookingDate} onChange={(e) => setBookingDate(e.target.value)} /></label>
              <label className="text-sm">Time<Input type="time" value={startTime} onChange={(e) => setStartTime(e.target.value)} /></label>
              <label className="text-sm">Guests<Input type="number" min={1} max={selectedService.capacity} value={guests} onChange={(e) => setGuests(Number(e.target.value))} /></label>
              <Button className="sm:col-span-3" disabled={busy} onClick={() => void submitBooking()}>{busy ? "Submitting…" : "Confirm booking"}</Button>
            </div>}
          </div>}
        </section>}
      </div>
    </main>
  );
}
