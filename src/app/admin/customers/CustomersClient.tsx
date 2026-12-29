"use client";

import * as React from "react";
import { QRCodeSVG } from "qrcode.react";
import { Search, UserPlus, Users, ShoppingBag, CalendarDays, Copy, Printer, QrCode } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useToast } from "@/components/ui/toast";

type Customer = { id: string; name: string; phone: string; email: string | null; address: string | null; notes: string | null; isActive: boolean; createdAt: string; _count: { orders: number; bookings: number } };
type Props = { slug: string; language: string };

export default function CustomersClient({ slug }: Props) {
  const { toast } = useToast();
  const [customers, setCustomers] = React.useState<Customer[]>([]);
  const [query, setQuery] = React.useState("");
  const [loading, setLoading] = React.useState(true);
  const [saving, setSaving] = React.useState(false);
  const [selectedCustomer, setSelectedCustomer] = React.useState<any | null>(null);
  const [historyLoading, setHistoryLoading] = React.useState(false);
  const [form, setForm] = React.useState({ name: "", phone: "", email: "", address: "", notes: "" });
  const origin = React.useSyncExternalStore(() => () => {}, () => window.location.origin, () => "");
  const customerUrl = origin ? `${origin}/r/${slug}/customer` : "";

  const load = React.useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetch(`/api/admin/customers?q=${encodeURIComponent(query)}`);
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not load customers");
      setCustomers(data);
    } catch (error) { toast({ title: error instanceof Error ? error.message : "Could not load customers", variant: "destructive" }); }
    finally { setLoading(false); }
  }, [query, toast]);
  React.useEffect(() => { const timer = window.setTimeout(() => void load(), 180); return () => window.clearTimeout(timer); }, [load]);

  const add = async (event: React.FormEvent) => {
    event.preventDefault(); setSaving(true);
    try {
      const response = await fetch("/api/admin/customers", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(form) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not add customer");
      setForm({ name: "", phone: "", email: "", address: "", notes: "" });
      toast({ title: "Customer added", variant: "success" }); await load();
    } catch (error) { toast({ title: error instanceof Error ? error.message : "Could not add customer", variant: "destructive" }); }
    finally { setSaving(false); }
  };

  const toggle = async (customer: Customer) => {
    const response = await fetch("/api/admin/customers", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: customer.id, customer: { name: customer.name, phone: customer.phone, email: customer.email || "", address: customer.address || "", notes: customer.notes || "", isActive: !customer.isActive } }) });
    const data = await response.json();
    if (!response.ok) toast({ title: data.error || "Could not update customer", variant: "destructive" }); else await load();
  };

  const edit = async (customer: Customer) => {
    const name = window.prompt("Customer name", customer.name); if (name === null) return;
    const phone = window.prompt("Mobile number", customer.phone); if (phone === null) return;
    const email = window.prompt("Email (optional)", customer.email || ""); if (email === null) return;
    const address = window.prompt("Delivery address (optional)", customer.address || ""); if (address === null) return;
    const notes = window.prompt("Customer notes (optional)", customer.notes || ""); if (notes === null) return;
    const response = await fetch("/api/admin/customers", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: customer.id, customer: { name, phone, email, address, notes, isActive: customer.isActive } }) });
    const data = await response.json();
    if (!response.ok) toast({ title: data.error || "Could not update customer", variant: "destructive" }); else { toast({ title: "Customer updated", variant: "success" }); await load(); }
  };

  const viewHistory = async (customer: Customer) => {
    setHistoryLoading(true);
    try {
      const response = await fetch(`/api/admin/customers?id=${encodeURIComponent(customer.id)}`);
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not load customer history");
      setSelectedCustomer(data);
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : "Could not load customer history", variant: "destructive" });
    } finally {
      setHistoryLoading(false);
    }
  };

  const downloadQr = async () => {
    if (!customerUrl) return;
    try {
      const { toDataURL } = await import("qrcode");
      const href = await toDataURL(customerUrl, { width: 900, margin: 2, errorCorrectionLevel: "H" });
      const link = document.createElement("a"); link.href = href; link.download = `${slug}-customer-qr.png`; link.click();
    } catch { toast({ title: "Could not download QR", variant: "destructive" }); }
  };

  return <div className="space-y-6 max-w-6xl mx-auto">
    <div><h1 className="text-2xl font-bold text-foreground">Our Customers</h1><p className="text-sm text-muted-foreground mt-1">Manage regular customers and share a reusable link for remote enquiries.</p></div>
    <Card><CardHeader><CardTitle className="flex items-center gap-2 text-base"><QrCode className="w-4 h-4" />Customer QR Code</CardTitle></CardHeader><CardContent className="flex flex-col sm:flex-row gap-5 items-start">
      <div className="p-2 border rounded-xl bg-white"><QRCodeSVG value={customerUrl || `/r/${slug}/customer`} size={144} includeMargin /></div>
      <div className="space-y-2 flex-1"><p className="text-sm font-medium">Share this link with your customers</p><p className="text-sm text-muted-foreground">Customers can browse from home. Registered and verified customers can place enabled remote orders or bookings; unregistered customers remain browse-only.</p><code className="block text-xs break-all rounded bg-muted p-2">{customerUrl || `/r/${slug}/customer`}</code>
        <div className="flex gap-2 flex-wrap"><Button size="sm" variant="outline" disabled={!customerUrl} onClick={() => navigator.clipboard.writeText(customerUrl).then(() => toast({ title: "Customer link copied", variant: "success" })).catch(() => toast({ title: "Could not copy link", variant: "destructive" }))}><Copy className="w-4 h-4 mr-1"/>Copy link</Button><Button size="sm" variant="outline" disabled={!customerUrl} onClick={() => void downloadQr()}>Download QR</Button><Button size="sm" variant="outline" onClick={() => window.print()}><Printer className="w-4 h-4 mr-1"/>Print</Button></div>
      </div>
    </CardContent></Card>
    <div className="grid lg:grid-cols-[minmax(280px,360px)_1fr] gap-5 items-start">
      <Card><CardHeader><CardTitle className="text-base flex gap-2 items-center"><UserPlus className="w-4 h-4"/>Add customer</CardTitle></CardHeader><CardContent><form className="space-y-3" onSubmit={add}>
        <label className="block text-sm">Customer name *<Input required maxLength={100} className="mt-1" value={form.name} onChange={e => setForm({ ...form, name: e.target.value })}/></label>
        <label className="block text-sm">Mobile number *<Input required type="tel" maxLength={30} className="mt-1" value={form.phone} onChange={e => setForm({ ...form, phone: e.target.value })}/></label>
        <label className="block text-sm">Email<Input type="email" className="mt-1" value={form.email} onChange={e => setForm({ ...form, email: e.target.value })}/></label>
        <label className="block text-sm">Delivery address<Input className="mt-1" value={form.address} onChange={e => setForm({ ...form, address: e.target.value })}/></label>
        <label className="block text-sm">Notes<Input className="mt-1" value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })}/></label>
        <Button disabled={saving} className="w-full">{saving ? "Saving…" : "Add customer"}</Button>
      </form></CardContent></Card>
      <Card><CardHeader><CardTitle className="text-base flex items-center gap-2"><Users className="w-4 h-4"/>Customer list</CardTitle><div className="relative mt-3"><Search className="absolute left-3 top-2.5 w-4 h-4 text-muted-foreground"/><Input className="pl-9" placeholder="Search name or mobile" value={query} onChange={e => setQuery(e.target.value)}/></div></CardHeader><CardContent>
        {loading ? <p className="py-8 text-center text-sm text-muted-foreground">Loading customers…</p> : customers.length === 0 ? <p className="py-8 text-center text-sm text-muted-foreground">No customers found. Add your first customer to get started.</p> : <div className="divide-y">{customers.map(customer => <div key={customer.id} className="py-3 flex flex-col sm:flex-row sm:items-center gap-3 justify-between"><div className="min-w-0"><p className="font-medium">{customer.name} <span className={`text-xs ml-1 ${customer.isActive ? "text-emerald-700" : "text-muted-foreground"}`}>{customer.isActive ? "Active" : "Inactive"}</span></p><p className="text-sm text-muted-foreground">{customer.phone}{customer.email ? ` · ${customer.email}` : ""}</p><p className="mt-1 text-xs text-muted-foreground flex gap-3"><span className="inline-flex items-center gap-1"><ShoppingBag className="w-3 h-3"/>{customer._count.orders} orders</span><span className="inline-flex items-center gap-1"><CalendarDays className="w-3 h-3"/>{customer._count.bookings} bookings</span></p></div><div className="flex gap-2"><Button size="sm" variant="outline" disabled={historyLoading} onClick={() => void viewHistory(customer)}>History</Button><Button size="sm" variant="outline" onClick={() => void edit(customer)}>Edit</Button><Button size="sm" variant="outline" onClick={() => void toggle(customer)}>{customer.isActive ? "Deactivate" : "Activate"}</Button></div></div>)}</div>}
      </CardContent></Card>
    </div>
    {selectedCustomer && <Card><CardHeader><CardTitle className="text-base">Customer history · {selectedCustomer.name}</CardTitle></CardHeader><CardContent className="grid md:grid-cols-2 gap-4">
      <div><p className="font-medium mb-2">Orders</p>{selectedCustomer.orders?.length ? <div className="space-y-2">{selectedCustomer.orders.map((order: any) => <div key={order.id} className="rounded border p-3 text-sm"><p>#{order.orderNumber} · {order.status} · {order.source}</p><p className="text-muted-foreground">{order.orderItems?.map((item: any) => `${item.menuItemName} ×${item.quantity}`).join(", ")}</p></div>)}</div> : <p className="text-sm text-muted-foreground">No orders yet.</p>}</div>
      <div><p className="font-medium mb-2">Bookings</p>{selectedCustomer.bookings?.length ? <div className="space-y-2">{selectedCustomer.bookings.map((booking: any) => <div key={booking.id} className="rounded border p-3 text-sm"><p>{booking.service?.name || booking.serviceName || "Service"} · {booking.status} · {booking.source}</p><p className="text-muted-foreground">{booking.bookingDate} at {booking.startMinutes}</p></div>)}</div> : <p className="text-sm text-muted-foreground">No bookings yet.</p>}</div>
    </CardContent></Card>}
  </div>;
}
