"use client";

import * as React from "react";
import { Search, UserPlus, Users, ShoppingBag, CalendarDays, Pencil, Check, X } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useToast } from "@/components/ui/toast";
import CustomerQrCard from "@/components/admin/CustomerQrCard";

type Customer = { id: string; name: string; phone: string; email: string | null; address: string | null; notes: string | null; isActive: boolean; createdAt: string; _count: { orders: number; bookings: number } };
type CustomerHistory = Customer & {
  orders: Array<{
    id: string;
    orderNumber: number;
    status: string;
    source: string;
    total?: string | number;
    createdAt?: string;
    orderItems?: Array<{ id: string; menuItemName: string; quantity: number }>;
  }>;
  bookings: Array<{
    id: string;
    serviceName?: string | null;
    service?: { name: string } | null;
    status: string;
    source: string;
    bookingDate: string;
    startMinutes: number;
    amount?: string | number | null;
  }>;
};
type Props = { slug: string; name: string; language: string; orderingEnabled: boolean; bookingEnabled: boolean };

const emptyForm = { name: "", phone: "", email: "", address: "", notes: "" };

function formatMinutes(minutes: number) {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

export default function CustomersClient({ slug, name, language, orderingEnabled, bookingEnabled }: Props) {
  const { toast } = useToast();
  const [customers, setCustomers] = React.useState<Customer[]>([]);
  const [query, setQuery] = React.useState("");
  const [loading, setLoading] = React.useState(true);
  const [saving, setSaving] = React.useState(false);
  const [selectedCustomer, setSelectedCustomer] = React.useState<CustomerHistory | null>(null);
  const [historyLoading, setHistoryLoading] = React.useState(false);
  const [form, setForm] = React.useState(emptyForm);
  const [editingId, setEditingId] = React.useState<string | null>(null);
  const [editForm, setEditForm] = React.useState(emptyForm);

  const load = React.useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetch(`/api/admin/customers?q=${encodeURIComponent(query)}`, { cache: "no-store" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not load customers");
      setCustomers(Array.isArray(data) ? data : []);
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : "Could not load customers", variant: "destructive" });
    } finally { setLoading(false); }
  }, [query, toast]);
  React.useEffect(() => { const timer = window.setTimeout(() => void load(), 180); return () => window.clearTimeout(timer); }, [load]);

  const add = async (event: React.FormEvent) => {
    event.preventDefault(); setSaving(true);
    try {
      const payload = {
        name: form.name.trim(),
        phone: form.phone.trim(),
        email: form.email.trim(),
        address: form.address.trim(),
        notes: form.notes.trim(),
      };
      const response = await fetch("/api/admin/customers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not add customer");
      setForm(emptyForm);
      setCustomers((prev) => [data as Customer, ...prev.filter((c) => c.id !== data.id)]);
      toast({ title: "Customer added", variant: "success" });
      void load();
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : "Could not add customer", variant: "destructive" });
    } finally { setSaving(false); }
  };

  const toggle = async (customer: Customer) => {
    const response = await fetch("/api/admin/customers", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: customer.id, customer: { name: customer.name, phone: customer.phone, email: customer.email || "", address: customer.address || "", notes: customer.notes || "", isActive: !customer.isActive } }) });
    const data = await response.json();
    if (!response.ok) toast({ title: data.error || "Could not update customer", variant: "destructive" });
    else { toast({ title: customer.isActive ? "Customer deactivated" : "Customer activated", variant: "success" }); await load(); }
  };

  const startEdit = (customer: Customer) => {
    setEditingId(customer.id);
    setEditForm({ name: customer.name, phone: customer.phone, email: customer.email || "", address: customer.address || "", notes: customer.notes || "" });
  };

  const saveEdit = async (customer: Customer) => {
    setSaving(true);
    try {
      const response = await fetch("/api/admin/customers", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: customer.id, customer: { ...editForm, isActive: customer.isActive } }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not update customer");
      setEditingId(null);
      toast({ title: "Customer updated", variant: "success" });
      await load();
    } catch (error) { toast({ title: error instanceof Error ? error.message : "Could not update customer", variant: "destructive" }); }
    finally { setSaving(false); }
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

  return <div className="space-y-6 max-w-6xl mx-auto">
    <div><h1 className="text-2xl font-bold text-foreground">Our Customers</h1><p className="text-sm text-muted-foreground mt-1">Register customers by name and mobile number, and share the permanent customer QR.</p></div>
    <CustomerQrCard slug={slug} name={name} language={language} orderingEnabled={orderingEnabled} bookingEnabled={bookingEnabled} />
    <div className="grid lg:grid-cols-[minmax(280px,360px)_1fr] gap-5 items-start">
      <Card><CardHeader><CardTitle className="text-base flex gap-2 items-center"><UserPlus className="w-4 h-4"/>Add customer</CardTitle></CardHeader><CardContent><form className="space-y-3" onSubmit={add}>
        <label className="block text-sm">Customer name *<Input required maxLength={100} className="mt-1" value={form.name} onChange={e => setForm({ ...form, name: e.target.value })}/></label>
        <label className="block text-sm">Mobile number *<Input required type="tel" maxLength={30} className="mt-1" value={form.phone} onChange={e => setForm({ ...form, phone: e.target.value })}/></label>
        <label className="block text-sm">Email<Input type="email" className="mt-1" value={form.email} onChange={e => setForm({ ...form, email: e.target.value })}/></label>
        <label className="block text-sm">Delivery address<Input className="mt-1" value={form.address} onChange={e => setForm({ ...form, address: e.target.value })}/></label>
        <label className="block text-sm">Notes<Input className="mt-1" value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })}/></label>
        <Button type="submit" disabled={saving} className="w-full">{saving ? "Saving…" : "Add customer"}</Button>
      </form></CardContent></Card>
      <Card><CardHeader><CardTitle className="text-base flex items-center gap-2"><Users className="w-4 h-4"/>Customer list</CardTitle><div className="relative mt-3"><Search className="absolute left-3 top-2.5 w-4 h-4 text-muted-foreground"/><Input className="pl-9" placeholder="Search name or mobile" value={query} onChange={e => setQuery(e.target.value)}/></div></CardHeader><CardContent>
        {loading ? <p className="py-8 text-center text-sm text-muted-foreground">Loading customers…</p> : customers.length === 0 ? <p className="py-8 text-center text-sm text-muted-foreground">No customers found. Add your first customer to get started.</p> : <div className="divide-y">{customers.map(customer => (
          <div key={customer.id} className="py-3">
            {editingId === customer.id ? (
              <div className="grid sm:grid-cols-2 gap-2 rounded-lg border bg-muted/30 p-3">
                <Input maxLength={100} placeholder="Name" value={editForm.name} onChange={e => setEditForm({ ...editForm, name: e.target.value })} />
                <Input type="tel" maxLength={30} placeholder="Mobile number" value={editForm.phone} onChange={e => setEditForm({ ...editForm, phone: e.target.value })} />
                <Input type="email" placeholder="Email (optional)" value={editForm.email} onChange={e => setEditForm({ ...editForm, email: e.target.value })} />
                <Input placeholder="Delivery address (optional)" value={editForm.address} onChange={e => setEditForm({ ...editForm, address: e.target.value })} />
                <Input className="sm:col-span-2" placeholder="Notes (optional)" value={editForm.notes} onChange={e => setEditForm({ ...editForm, notes: e.target.value })} />
                <div className="sm:col-span-2 flex gap-2">
                  <Button size="sm" disabled={saving || !editForm.name.trim() || !editForm.phone.trim()} onClick={() => void saveEdit(customer)}><Check className="w-3.5 h-3.5 mr-1" />Save</Button>
                  <Button size="sm" variant="outline" onClick={() => setEditingId(null)}><X className="w-3.5 h-3.5 mr-1" />Cancel</Button>
                </div>
              </div>
            ) : (
              <div className="flex flex-col sm:flex-row sm:items-center gap-3 justify-between">
                <div className="min-w-0">
                  <p className="font-medium">{customer.name} <span className={`text-xs ml-1 ${customer.isActive ? "text-emerald-700" : "text-muted-foreground"}`}>{customer.isActive ? "Active" : "Inactive"}</span></p>
                  <p className="text-sm text-muted-foreground">{customer.phone}{customer.email ? ` · ${customer.email}` : ""}</p>
                  <p className="mt-1 text-xs text-muted-foreground flex gap-3"><span className="inline-flex items-center gap-1"><ShoppingBag className="w-3 h-3"/>{customer._count.orders} orders</span><span className="inline-flex items-center gap-1"><CalendarDays className="w-3 h-3"/>{customer._count.bookings} bookings</span></p>
                </div>
                <div className="flex gap-2 flex-wrap">
                  <Button size="sm" variant="outline" disabled={historyLoading} onClick={() => void viewHistory(customer)}>History</Button>
                  <Button size="sm" variant="outline" onClick={() => startEdit(customer)}><Pencil className="w-3.5 h-3.5 mr-1" />Edit</Button>
                  <Button size="sm" variant="outline" onClick={() => void toggle(customer)}>{customer.isActive ? "Deactivate" : "Activate"}</Button>
                </div>
              </div>
            )}
          </div>
        ))}</div>}
      </CardContent></Card>
    </div>
    {selectedCustomer && <Card><CardHeader><CardTitle className="text-base">Customer history · {selectedCustomer.name}</CardTitle></CardHeader><CardContent className="grid md:grid-cols-2 gap-4">
      <div><p className="font-medium mb-2">Orders</p>{selectedCustomer.orders?.length ? <div className="space-y-2">{selectedCustomer.orders.map((order) => <div key={order.id} className="rounded border p-3 text-sm"><p>#{order.orderNumber} · {order.status} · {order.source}</p><p className="text-muted-foreground">{order.orderItems?.map((item) => `${item.menuItemName} ×${item.quantity}`).join(", ")}</p></div>)}</div> : <p className="text-sm text-muted-foreground">No orders yet.</p>}</div>
      <div><p className="font-medium mb-2">Bookings</p>{selectedCustomer.bookings?.length ? <div className="space-y-2">{selectedCustomer.bookings.map((booking) => <div key={booking.id} className="rounded border p-3 text-sm"><p>{booking.service?.name || booking.serviceName || "Service"} · {booking.status} · {booking.source}</p><p className="text-muted-foreground">{booking.bookingDate} at {formatMinutes(booking.startMinutes)}</p></div>)}</div> : <p className="text-sm text-muted-foreground">No bookings yet.</p>}</div>
    </CardContent></Card>}
  </div>;
}
