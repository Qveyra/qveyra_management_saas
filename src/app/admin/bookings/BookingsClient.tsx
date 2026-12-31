"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { t, orderStatusLabel } from "@/lib/i18n";
import { formatCurrency } from "@/lib/utils";
import { bookingElapsedMinutes, bookingServiceName } from "@/lib/booking-time";
import { computeSlotOccupancy, type OccupancyServiceConfig } from "@/lib/booking-occupancy";
import { quoteEarlyFinishDiscount } from "@/lib/booking-pricing";
import { useToast } from "@/components/ui/toast";
import StatusChip from "@/components/admin/StatusChip";
import { downloadCsv, todayStamp } from "@/lib/csv";
import { Loader2, Phone, Users, Clock, StickyNote, Check, X, Trash2, CheckCheck, CalendarDays, Download, Receipt, Plus, CalendarClock } from "lucide-react";

interface BookingService {
  name: string;
  type: string;
}

interface Booking {
  id: string;
  source?: string;
  customer?: { name: string; phone: string } | null;
  contactName: string;
  contactPhone: string;
  note: string | null;
  bookingDate: string;
  startMinutes: number;
  durationMinutes: number;
  guests: number;
  status: string;
  createdAt: string;
  planId: string | null;
  planName: string | null;
  amount: string | null;
  chargedAmount?: string | null;
  discountAmount?: string | null;
  discountPercent?: string | null;
  serviceId?: string | null;
  service?: BookingService | null;
  serviceName?: string | null;
  endDate?: string | null;
  endMinutes?: number | null;
  selectedResourceId?: string | null;
}

type ViewMode = "date" | "awaiting-payment";

export interface AdminOccupancyService extends OccupancyServiceConfig {
  id: string;
  name: string;
  isActive: boolean;
  plans?: { id: string; name: string; price: string; durationMinutes: number; isActive: boolean }[];
}

interface Props {
  initialDate: string;
  initialBookings: Booking[];
  language?: string;
  currency?: string;
  initialView?: ViewMode;
  services?: AdminOccupancyService[];
  accountType?: string | null;
}

function timeLabel(minutes: number): string {
  const h = String(Math.floor(minutes / 60)).padStart(2, "0");
  const m = String(minutes % 60).padStart(2, "0");
  return `${h}:${m}`;
}

function minutesOfTime(value: string): number {
  const [h, m] = value.split(":").map(Number);
  return (Number.isFinite(h) ? Math.max(0, Math.min(23, Math.floor(h))) : 0) * 60 +
    (Number.isFinite(m) ? Math.max(0, Math.min(59, Math.floor(m))) : 0);
}

interface BookingFormValues {
  serviceId: string;
  bookingDate: string;
  startTime: string;
  endTime: string;
  durationMinutes: number;
  endDate: string;
  contactName: string;
  contactPhone: string;
  guests: number;
  note: string;
  planId: string;
  selectedResourceId: string;
  confirmImmediately: boolean;
}

type BookingDialogMode = { mode: "create" } | { mode: "reschedule"; booking: Booking };

export default function BookingsClient({
  initialDate,
  initialBookings,
  language = "EN",
  currency = "Rs.",
  initialView = "date",
  services = [],
  accountType = null,
}: Props) {
  const router = useRouter();
  const { toast } = useToast();
  const [date, setDate] = React.useState(initialDate);
  const [view, setView] = React.useState<ViewMode>(initialView);
  const [bookings, setBookings] = React.useState<Booking[]>(initialBookings);
  const [loading, setLoading] = React.useState(false);
  const [updatingId, setUpdatingId] = React.useState<string | null>(null);
  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const [occupancyServiceId, setOccupancyServiceId] = React.useState<string>(
    () => services.find((s) => s.isActive && s.isBookable)?.id ?? services[0]?.id ?? ""
  );
  const [finishDialog, setFinishDialog] = React.useState<{
    booking: Booking;
    usedMinutes: number;
    chargeMode: "FULL" | "EARLY_DISCOUNT";
  } | null>(null);
  const [formDialog, setFormDialog] = React.useState<BookingDialogMode | null>(null);
  const [formSaving, setFormSaving] = React.useState(false);
  const [formError, setFormError] = React.useState<string | null>(null);
  const [form, setForm] = React.useState<BookingFormValues>({
    serviceId: "",
    bookingDate: date,
    startTime: "09:00",
    endTime: "09:00",
    durationMinutes: 60,
    endDate: "",
    contactName: "",
    contactPhone: "",
    guests: 1,
    note: "",
    planId: "",
    selectedResourceId: "",
    confirmImmediately: true,
  });

  const bookableServices = React.useMemo(
    () => services.filter((s) => s.isActive && s.isBookable),
    [services]
  );
  const occupancyService = bookableServices.find((s) => s.id === occupancyServiceId) ?? bookableServices[0] ?? null;
  const occupancy = React.useMemo(() => {
    if (!occupancyService) return null;
    return computeSlotOccupancy({
      service: occupancyService,
      bookings: bookings.filter(
        (b) =>
          b.serviceId === occupancyService.id ||
          b.service?.name === occupancyService.name ||
          b.serviceName === occupancyService.name
      ),
      bookingDate: date,
      accountType,
    });
  }, [occupancyService, bookings, date, accountType]);
  const finishQuote = finishDialog
    ? quoteEarlyFinishDiscount({
        totalAmount: Number(finishDialog.booking.amount ?? 0),
        durationMinutes: finishDialog.booking.durationMinutes,
        usedMinutes: finishDialog.usedMinutes,
      })
    : null;



  const selected = React.useMemo(
    () => bookings.find((b) => b.id === selectedId) ?? null,
    [bookings, selectedId]
  );

  // Refetch when the user changes date/view. Skip the initial mount because the
  // server already provided initialBookings (and calling router.refresh() here
  // caused a reload loop, especially with locale-dependent date rendering).
  const didMount = React.useRef(false);
  React.useEffect(() => {
    if (!didMount.current) {
      didMount.current = true;
      return;
    }
    let cancelled = false;
    setLoading(true);
    const url = view === "awaiting-payment"
      ? `/api/admin/bookings?status=awaiting-payment`
      : `/api/admin/bookings?date=${date}`;
    fetch(url)
      .then((res) => (res.ok ? res.json() : Promise.reject()))
      .then((data) => {
        if (!cancelled) setBookings(data);
      })
      .catch(() => {})
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [date, view]);

  // Keep the URL shareable (so dashboard links / refresh land on the same view).
  // Skip initial mount to avoid an unnecessary replace/re-render loop.
  const didSyncUrl = React.useRef(false);
  React.useEffect(() => {
    if (!didSyncUrl.current) {
      didSyncUrl.current = true;
      return;
    }
    const params = new URLSearchParams();
    if (view === "awaiting-payment") params.set("view", "awaiting-payment");
    else params.set("date", date);
    const base = window.location.pathname.startsWith("/bookings-admin") ? "/bookings-admin/bookings" : "/admin/bookings";
    router.replace(`${base}?${params.toString()}`);
  }, [date, view, router]);

  const reloadBookings = React.useCallback(async () => {
    const url = view === "awaiting-payment"
      ? `/api/admin/bookings?status=awaiting-payment`
      : `/api/admin/bookings?date=${date}`;
    setLoading(true);
    try {
      const res = await fetch(url, { cache: "no-store" });
      if (res.ok) setBookings(await res.json());
    } catch {
      // Best-effort refresh; keep the currently rendered list.
    } finally {
      setLoading(false);
    }
  }, [date, view]);

  const selectedFormService = bookableServices.find((s) => s.id === form.serviceId) ?? null;
  const activeFormResources = (selectedFormService?.resources ?? []).filter((r) => r.isActive !== false);

  const openCreateDialog = () => {
    const svc = occupancyService ?? bookableServices[0];
    const startTime = timeLabel(svc?.openingMinutes ?? 540);
    setFormError(null);
    setForm({
      serviceId: svc?.id ?? "",
      bookingDate: date,
      startTime,
      endTime: startTime,
      durationMinutes: svc?.slotDurationMinutes ?? 60,
      endDate: "",
      contactName: "",
      contactPhone: "",
      guests: 1,
      note: "",
      planId: "",
      selectedResourceId: "",
      confirmImmediately: true,
    });
    setFormDialog({ mode: "create" });
  };

  const openRescheduleDialog = (booking: Booking) => {
    const startTime = timeLabel(booking.startMinutes);
    const endTime = timeLabel(booking.endMinutes ?? booking.startMinutes);
    setFormError(null);
    setForm({
      serviceId: booking.serviceId ?? "",
      bookingDate: booking.bookingDate,
      startTime,
      endTime,
      durationMinutes: booking.durationMinutes,
      endDate: booking.endDate ?? "",
      contactName: booking.contactName,
      contactPhone: booking.contactPhone,
      guests: booking.guests,
      note: booking.note ?? "",
      planId: booking.planId ?? "",
      selectedResourceId: booking.selectedResourceId ?? "",
      confirmImmediately: true,
    });
    setFormDialog({ mode: "reschedule", booking });
  };

  const submitForm = async () => {
    if (!formDialog) return;
    setFormSaving(true);
    setFormError(null);
    const isCreate = formDialog.mode === "create";
    const url = isCreate
      ? "/api/admin/bookings"
      : `/api/admin/bookings/${formDialog.booking.id}`;
    const body = isCreate
      ? {
          serviceId: form.serviceId,
          bookingDate: form.bookingDate,
          startMinutes: minutesOfTime(form.startTime),
          durationMinutes: Number(form.durationMinutes),
          endDate: form.endDate || null,
          endMinutes: form.endDate ? minutesOfTime(form.endTime) : null,
          contactName: form.contactName.trim(),
          contactPhone: form.contactPhone.trim(),
          guests: Number(form.guests),
          note: form.note.trim() || undefined,
          planId: form.planId || null,
          selectedResourceId: form.selectedResourceId || null,
          confirmImmediately: form.confirmImmediately,
        }
      : {
          bookingDate: form.bookingDate,
          startMinutes: minutesOfTime(form.startTime),
          durationMinutes: Number(form.durationMinutes),
          endDate: form.endDate || null,
          endMinutes: form.endDate ? minutesOfTime(form.endTime) : null,
          guests: Number(form.guests),
          selectedResourceId: form.selectedResourceId || null,
          note: form.note.trim() || null,
        };

    try {
      const res = await fetch(url, {
        method: isCreate ? "POST" : "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setFormError(typeof data.error === "string" ? data.error : "Could not save booking.");
        return;
      }
      toast({
        title: isCreate ? "Walk-in booking created" : "Booking rescheduled",
        variant: "success",
      });
      setFormDialog(null);
      setSelectedId(null);
      if (form.bookingDate !== date) setDate(form.bookingDate);
      else void reloadBookings();
    } catch {
      setFormError("Something went wrong. Try again.");
    } finally {
      setFormSaving(false);
    }
  };

  const changeStatus = async (booking: Booking, status: "ACCEPTED" | "REJECTED" | "CANCELLED" | "COMPLETED") => {
    setUpdatingId(booking.id);
    try {
      const res = await fetch(`/api/admin/bookings/${booking.id}/status`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status }),
      });
      if (res.ok) {
        toast({ title: `Booking ${status.toLowerCase().replace("_", " ")}`, variant: "success" });
        setBookings((prev) => {
          // In "awaiting payment" view, paid/cancelled bookings no longer belong here.
          if (view === "awaiting-payment" && status !== "ACCEPTED") {
            return prev.filter((b) => b.id !== booking.id);
          }
          return prev.map((b) => (b.id === booking.id ? { ...b, status } : b));
        });
        router.refresh();
      } else {
        const err = await res.json();
        toast({ title: "Could not update booking", variant: "destructive", description: err.error });
      }
    } catch {
      toast({ title: "Something went wrong", variant: "destructive" });
    } finally {
      setUpdatingId(null);
    }
  };

  const openFinishDialog = (booking: Booking) => {
    const elapsed = bookingElapsedMinutes(
      booking.bookingDate,
      booking.startMinutes
    );
    const usedMinutes = Math.min(
      booking.durationMinutes,
      Math.max(0, elapsed)
    );
    setFinishDialog({ booking, usedMinutes, chargeMode: "FULL" });
  };

  const confirmFinish = async () => {
    if (!finishDialog) return;
    const { booking, chargeMode, usedMinutes } = finishDialog;
    setUpdatingId(booking.id);
    try {
      const res = await fetch(`/api/admin/bookings/${booking.id}/status`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          status: "COMPLETED",
          chargeMode,
          earlyCheckout: usedMinutes < booking.durationMinutes,
          ...(chargeMode === "EARLY_DISCOUNT" ? { usedMinutes } : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        const quote = data.quote;
        toast({
          title: quote
            ? `${t(language, "Booking completed", "बुकिङ सम्पन्न")} · ${quote.discountPercent}% ${t(language, "discount", "छुट")}`
            : t(language, "Booking completed · full amount charged", "बुकिङ सम्पन्न · पूरा रकम लिइयो"),
          variant: "success",
        });
        setBookings((prev) =>
          view === "awaiting-payment"
            ? prev.filter((b) => b.id !== booking.id)
            : prev.map((b) =>
                b.id === booking.id
                  ? {
                      ...b,
                      status: "COMPLETED",
                      chargedAmount: quote ? String(quote.payableAmount) : b.amount,
                      discountAmount: quote ? String(quote.discountAmount) : null,
                      discountPercent: quote ? String(quote.discountPercent) : null,
                    }
                  : b
              )
        );
        setFinishDialog(null);
        router.refresh();
      } else {
        toast({ title: "Could not complete booking", variant: "destructive", description: data.error });
      }
    } catch {
      toast({ title: "Something went wrong", variant: "destructive" });
    } finally {
      setUpdatingId(null);
    }
  };

  const statusBadge = (status: string) => (
    <StatusChip status={status} label={orderStatusLabel(status, language)} />
  );

  const formatRange = (b: Booking) =>
    `${timeLabel(b.startMinutes)}–${timeLabel(b.startMinutes + b.durationMinutes)}`;

  const formatCreated = (iso: string) => {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    // Fixed locale/timezone to avoid SSR/client hydration mismatches (which can
    // trigger reload loops in dev).
    return d.toLocaleString("en-GB", {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone: "Asia/Kathmandu",
    });
  };

  const totals = React.useMemo(() => {
    const upcoming = bookings.filter(
      (b) => (b.status === "PENDING" || b.status === "ACCEPTED") && b.createdAt
    ).length;
    const pendingUpcoming = bookings.filter((b) => b.status === "PENDING").length;
    return { pendingUpcoming, upcoming };
  }, [bookings]);

  const orderedBookings = React.useMemo(() => {
    const priority = (b: Booking) =>
      b.status === "PENDING" ? 0 : b.status === "ACCEPTED" ? 1 : 2;
    return [...bookings].sort((a, b) => {
      if (priority(a) !== priority(b)) return priority(a) - priority(b);
      return a.startMinutes - b.startMinutes;
    });
  }, [bookings]);

  const exportBookings = () => {
    const rows: (string | number | null | undefined)[][] = [
      ["Date", "Time / Plan", "Service", "Guest", "Phone", "Guests", "Status", "Amount", "Charged", "Discount %", "Note", "Created at"],
    ];
    for (const b of bookings) {
      rows.push([
        b.bookingDate,
        b.planName ?? `${timeLabel(b.startMinutes)}–${timeLabel(b.startMinutes + b.durationMinutes)}`,
        bookingServiceName(b),
        b.contactName,
        b.contactPhone,
        b.guests,
        b.status,
        b.amount ?? "",
        b.chargedAmount ?? "",
        b.discountPercent ?? "",
        b.note ?? "",
        b.createdAt,
      ]);
    }
    downloadCsv(`bookings-${date || todayStamp()}.csv`, rows);
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="inline-flex items-center gap-1 rounded-xl border border-border bg-card p-1">
          <button
            type="button"
            onClick={() => setView("date")}
            className={`px-3 py-1.5 rounded-lg text-sm font-medium transition-colors ${view === "date" ? "bg-primary text-primary-foreground shadow-sm" : "text-muted-foreground hover:bg-muted/40"}`}
          >
            {t(language, "By date", "मिति अनुसार")}
          </button>
          <button
            type="button"
            onClick={() => setView("awaiting-payment")}
            className={`px-3 py-1.5 rounded-lg text-sm font-medium transition-colors ${view === "awaiting-payment" ? "bg-primary text-primary-foreground shadow-sm" : "text-muted-foreground hover:bg-muted/40"}`}
          >
            {t(language, "Awaiting payment", "भुक्तानी पर्खिरहेको")}
          </button>
        </div>

        {view === "date" ? (
          <div className="flex items-center gap-2 bg-card rounded-xl border border-border px-3 py-2">
            <CalendarDays className="w-4 h-4 text-muted-foreground" />
            <input
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
              className="text-sm text-foreground focus:outline-none"
            />
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">
            {t(language, "Accepted bookings across all dates that are not marked paid yet.", "सबै मितिका स्वीकृत बुकिङ जसको भुक्तानी अझै चिन्ह लगाइएको छैन।")}
          </p>
        )}

        <div className="text-sm text-muted-foreground">
          {view === "awaiting-payment" ? (
            <>
              <span className="font-semibold text-primary-text">{bookings.length}</span> {t(language, "awaiting payment", "भुक्तानी पर्खिरहेको")}
            </>
          ) : (
            <>
              <span className="font-semibold text-[#B45309]">{totals.pendingUpcoming}</span> {t(language, "awaiting decision", "निर्णय पर्खंदै")} ·{" "}
              <span className="font-semibold text-foreground">{totals.upcoming}</span> {t(language, "open", "खुला")}
            </>
          )}
        </div>
        {bookableServices.length > 0 && (
          <button
            type="button"
            onClick={openCreateDialog}
            className="ml-auto flex items-center gap-2 px-3 py-2 rounded-lg bg-primary text-primary-foreground text-sm font-medium hover:bg-primary/90"
          >
            <Plus className="w-4 h-4" />
            {t(language, "New booking", "नयाँ बुकिङ")}
          </button>
        )}
        <button
          onClick={exportBookings}
          disabled={bookings.length === 0}
          className={`flex items-center gap-2 px-3 py-2 rounded-lg border border-border bg-card text-sm font-medium text-foreground hover:bg-muted/40 disabled:opacity-50 ${bookableServices.length > 0 ? "" : "ml-auto"}`}
        >
          <Download className="w-4 h-4" />
          {t(language, "Export CSV", "CSV निर्यात")}
        </button>
      </div>

      {view === "date" && occupancyService && occupancy && (
        <div className="bg-card rounded-2xl border border-border p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-foreground">
                {t(language, "Slot occupancy", "स्लट उपलब्धता")} · {date}
              </h2>
              <p className="text-xs text-muted-foreground mt-0.5">
                {language === "NE" ? occupancy.summary.ruleNep : occupancy.summary.ruleEn}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <select
                value={occupancyService.id}
                onChange={(e) => setOccupancyServiceId(e.target.value)}
                className="rounded-lg border border-border bg-card px-3 py-1.5 text-sm text-foreground"
              >
                {bookableServices.map((s) => (
                  <option key={s.id} value={s.id}>{s.name}</option>
                ))}
              </select>
              <span className={`text-xs font-semibold px-2.5 py-1 rounded-full ${
                occupancy.summary.freeSlots === 0
                  ? "bg-[#FEE2E2] text-[#DC2626]"
                  : "bg-primary/10 text-primary-text"
              }`}>
                {t(
                  language,
                  `${occupancy.summary.fullSlots} of ${occupancy.summary.totalSlots} slots full · ${occupancy.summary.bookedGuests}/${occupancy.summary.maxGuests} guests`,
                  `${occupancy.summary.totalSlots} मध्ये ${occupancy.summary.fullSlots} स्लट भरिए · ${occupancy.summary.bookedGuests}/${occupancy.summary.maxGuests} जना`
                )}
              </span>
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
            {occupancy.slots.map((slot) => {
              const usedPercent = slot.venueCount
                ? Math.min(100, Math.round((slot.bookedVenues / slot.venueCount) * 100))
                : 0;
              return (
                <div
                  key={slot.startMinutes}
                  className={`rounded-xl border p-3 space-y-2 ${
                    slot.isFull
                      ? "border-red-200 bg-red-50/70"
                      : slot.isPast
                      ? "border-border bg-muted/40"
                      : "border-border bg-background"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="font-semibold text-sm text-foreground">{slot.startLabel}–{slot.endLabel}</p>
                      <p className="text-[11px] text-muted-foreground">
                        {slot.bookedVenues}/{slot.venueCount} {t(language, "venues occupied", "स्थान भरिएको")}
                      </p>
                    </div>
                    <span className={`shrink-0 rounded-full px-2 py-1 text-[10px] font-bold ${
                      slot.isFull
                        ? "bg-red-100 text-red-700"
                        : slot.isPast
                        ? "bg-muted text-muted-foreground"
                        : "bg-emerald-100 text-emerald-700"
                    }`}>
                      {slot.isPast
                        ? t(language, "Passed", "बित्यो")
                        : slot.isFull
                        ? t(language, "Full", "भरियो")
                        : t(language, "Available", "उपलब्ध")}
                    </span>
                  </div>
                  <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                    <div
                      className={`h-full rounded-full ${slot.isFull ? "bg-red-500" : "bg-primary"}`}
                      style={{ width: `${usedPercent}%` }}
                    />
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {slot.isPast
                      ? t(language, "This time has passed", "यो समय बितिसकेको छ")
                      : slot.isFull
                      ? t(language, `Full until ${slot.endLabel}`, `${slot.endLabel} सम्म भरिएको`)
                      : `${slot.remainingVenues} ${t(language, "available", "उपलब्ध")}`}
                  </p>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {loading && bookings.length === 0 ? (
        <div className="flex items-center justify-center py-16 text-muted-foreground">
          <Loader2 className="w-6 h-6 animate-spin" />
        </div>
      ) : bookings.length === 0 ? (
        <div className="bg-card rounded-2xl border border-dashed border-border p-10 text-center">
          <CalendarDays className="mx-auto h-8 w-8 text-primary-text" aria-hidden="true" />
          <p className="mt-3 text-base font-semibold text-foreground">
            {view === "awaiting-payment"
              ? t(language, "No bookings awaiting payment", "भुक्तानी पर्खिरहेको कुनै बुकिङ छैन")
              : t(language, "No bookings on this date", "यस मितिको कुनै बुकिङ छैन")}
          </p>
          <p className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">
            {view === "awaiting-payment"
              ? t(language, "Accepted bookings that still need to be marked paid will show up here, from any date.", "कुनै पनि मितिका स्वीकृत तर भुक्तानी नचिन्हिएका बुकिङ यहाँ देखिनेछन्।")
              : t(language, "Pick another date, or share your booking page so guests can request a slot.", "अर्को मिति छान्नुहोस्, वा ग्राहकहरूले स्लट अनुरोध गर्न बुकिङ पृष्ठ सेयर गर्नुहोस्।")}
          </p>
        </div>
      ) : (
        <div className="grid gap-3">
          {orderedBookings.map((b) => (
            <div
              key={b.id}
              role="button"
              tabIndex={0}
              onClick={() => setSelectedId(b.id)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  setSelectedId(b.id);
                }
              }}
              className="w-full text-left bg-card rounded-2xl border border-border p-5 space-y-3 hover:border-primary/20 hover:shadow-sm transition-all cursor-pointer focus:outline-none focus:ring-2 focus:ring-orange-200"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <p className="font-semibold text-foreground">{b.contactName || t(language, "Guest", "पाहुना")}</p>
                    {statusBadge(b.status)}
                    {b.source && (
                      <span className="rounded-full border border-border px-2 py-0.5 text-[10px] font-semibold text-muted-foreground">
                        {b.source === "REMOTE_CUSTOMER" ? "Remote Customer QR" : b.source === "ADMIN" ? "Admin" : "Table / Customer"}
                      </span>
                    )}
                    <span
                      className="step-pill"
                      data-state={b.status === "PENDING" ? "current" : b.status === "ACCEPTED" ? "todo" : "done"}
                    >
                      {b.status === "PENDING"
                        ? t(language, "Needs action", "कार्य आवश्यक")
                        : b.status === "ACCEPTED"
                          ? t(language, "Waiting", "पर्खिरहेको")
                          : t(language, "Done", "सम्पन्न")}
                    </span>
                  </div>
                  <p className="text-sm text-muted-foreground mt-0.5">
                    {b.bookingDate} · {formatRange(b)}
                    {b.planName ? <span className="text-muted-foreground"> · {b.planName}</span> : null}
                  </p>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    {t(language, "Requested", "अनुरोध गरिएको")} {formatCreated(b.createdAt)}
                  </p>
                </div>
                <div className="flex items-center gap-2 flex-wrap" onClick={(e) => e.stopPropagation()}>
                  {b.status === "PENDING" && (
                    <>
                      <button
                        onClick={() => changeStatus(b, "ACCEPTED")}
                        disabled={updatingId === b.id}
                        className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#166534] hover:bg-[#14532d] text-white text-xs font-medium"
                      >
                        {updatingId === b.id ? <Loader2 className="w-3 h-3 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                        {t(language, "Accept", "स्वीकार गर्नुहोस्")}
                      </button>
                      <button
                        onClick={() => changeStatus(b, "REJECTED")}
                        disabled={updatingId === b.id}
                        className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#FEE2E2] text-[#DC2626] hover:bg-[#FECACA] text-xs font-medium"
                      >
                        {updatingId === b.id ? <Loader2 className="w-3 h-3 animate-spin" /> : <X className="w-3.5 h-3.5" />}
                        {t(language, "Reject", "अस्वीकार गर्नुहोस्")}
                      </button>
                    </>
                  )}
                  {b.status === "ACCEPTED" && (
                    <button
                      onClick={() => openFinishDialog(b)}
                      disabled={updatingId === b.id}
                      className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary/10 text-primary-text hover:bg-blue-200 text-xs font-medium"
                    >
                      {updatingId === b.id ? <Loader2 className="w-3 h-3 animate-spin" /> : <CheckCheck className="w-3.5 h-3.5" />}
                      {t(language, "Finish & charge", "समाप्त र भुक्तानी")}
                    </button>
                  )}
                  {(b.status === "PENDING" || b.status === "ACCEPTED") && (
                    <button
                      type="button"
                      onClick={() => openRescheduleDialog(b)}
                      className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-border bg-card text-foreground hover:bg-muted/40 text-xs font-medium"
                    >
                      <CalendarClock className="w-3.5 h-3.5" />
                      {t(language, "Reschedule", "मिति सार्नुहोस्")}
                    </button>
                  )}
                  {(b.status === "PENDING" || b.status === "ACCEPTED") && (
                    <button
                      onClick={() => changeStatus(b, "CANCELLED")}
                      disabled={updatingId === b.id}
                      className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-border text-muted-foreground hover:text-[#DC2626] hover:border-[#FECACA] text-xs font-medium"
                    >
                      {updatingId === b.id ? <Loader2 className="w-3 h-3 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
                      {t(language, "Cancel", "रद्द गर्नुहोस्")}
                    </button>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap gap-x-5 gap-y-1.5 text-sm text-muted-foreground">
                <span className="flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-primary/70" /> {bookingServiceName(b)}
                </span>
                <span className="flex items-center gap-1.5"><Users className="w-4 h-4 text-muted-foreground" /> {b.guests} {t(language, "guests", "जना")}</span>
                <span className="flex items-center gap-1.5"><Phone className="w-4 h-4 text-muted-foreground" /> {b.contactPhone}</span>
                <span className="flex items-center gap-1.5">
                  <Clock className="w-4 h-4 text-muted-foreground" /> {formatRange(b)}
                </span>
                {b.discountPercent != null && Number(b.discountPercent) > 0 ? (
                  <span className="font-semibold text-[#15803D]">
                    {formatCurrency(Number(b.chargedAmount ?? b.amount ?? 0), currency)}
                    <span className="ml-1 text-xs text-[#B45309]">
                      ({Number(b.discountPercent)}% {t(language, "early-finish discount", "चाँडो सकिएको छुट")})
                    </span>
                  </span>
                ) : b.amount != null ? (
                  <span className="font-semibold text-foreground">{formatCurrency(Number(b.amount), currency)}</span>
                ) : null}
              </div>
              {b.note && (
                <p className="flex items-start gap-1.5 text-sm text-muted-foreground bg-muted/40 rounded-lg px-3 py-2">
                  <StickyNote className="w-4 h-4 text-muted-foreground mt-0.5 shrink-0" /> <span className="line-clamp-2">{b.note}</span>
                </p>
              )}
            </div>
          ))}
        </div>
      )}

      {selected && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/40 p-0 sm:p-4"
          onClick={() => setSelectedId(null)}
          role="dialog"
          aria-modal="true"
        >
          <div
            className="w-full sm:max-w-lg bg-card rounded-t-2xl sm:rounded-2xl border border-border shadow-xl max-h-[90vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-4 p-5 border-b border-border">
              <div className="min-w-0">
                <p className="text-xs font-medium text-primary-text uppercase tracking-wide">
                  {t(language, "Booking request", "बुकिङ अनुरोध")}
                </p>
                <h2 className="text-xl font-bold text-foreground mt-1 truncate">
                  {selected.contactName || t(language, "Guest", "पाहुना")}
                </h2>
                <div className="mt-2">{statusBadge(selected.status)}</div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedId(null)}
                className="w-9 h-9 rounded-lg border border-border flex items-center justify-center text-muted-foreground hover:bg-muted/40 shrink-0"
                aria-label={t(language, "Close", "बन्द गर्नुहोस्")}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="rounded-xl bg-muted/40 p-3">
                  <p className="text-xs text-muted-foreground">{t(language, "Service", "सेवा")}</p>
                  <p className="text-sm font-medium text-foreground mt-1">{bookingServiceName(selected)}</p>
                </div>
                <div className="rounded-xl bg-muted/40 p-3">
                  <p className="text-xs text-muted-foreground">{t(language, "Date", "मिति")}</p>
                  <p className="text-sm font-medium text-foreground mt-1">{selected.bookingDate}</p>
                </div>
                <div className="rounded-xl bg-muted/40 p-3">
                  <p className="text-xs text-muted-foreground">{t(language, "Time", "समय")}</p>
                  <p className="text-sm font-medium text-foreground mt-1">{formatRange(selected)}</p>
                </div>
                <div className="rounded-xl bg-muted/40 p-3">
                  <p className="text-xs text-muted-foreground">{t(language, "Plan / duration", "योजना / अवधि")}</p>
                  <p className="text-sm font-medium text-foreground mt-1">
                    {selected.planName ?? `${Math.round(selected.durationMinutes / 60)}h`}
                  </p>
                </div>
                <div className="rounded-xl bg-muted/40 p-3">
                  <p className="text-xs text-muted-foreground">{t(language, "Guests", "पाहुना")}</p>
                  <p className="text-sm font-medium text-foreground mt-1">{selected.guests}</p>
                </div>
                <div className="rounded-xl bg-muted/40 p-3">
                  <p className="text-xs text-muted-foreground">{t(language, "Amount", "रकम")}</p>
                  <p className="text-sm font-medium text-foreground mt-1">
                    {selected.discountPercent != null && Number(selected.discountPercent) > 0
                      ? `${currency} ${Number(selected.chargedAmount ?? selected.amount ?? 0).toFixed(2)} (${Number(selected.discountPercent)}% ${t(language, "off", "छुट")})`
                      : selected.amount != null
                      ? `${currency} ${Number(selected.amount).toFixed(2)}`
                      : "—"}
                  </p>
                </div>
                <div className="rounded-xl bg-muted/40 p-3">
                  <p className="text-xs text-muted-foreground">{t(language, "Phone", "फोन")}</p>
                  <p className="text-sm font-medium text-foreground mt-1">{selected.contactPhone}</p>
                </div>
                <div className="rounded-xl bg-muted/40 p-3">
                  <p className="text-xs text-muted-foreground">{t(language, "Requested at", "अनुरोध समय")}</p>
                  <p className="text-sm font-medium text-foreground mt-1">{formatCreated(selected.createdAt)}</p>
                </div>
              </div>

              <div className="rounded-xl bg-muted/40 p-3">
                <p className="text-xs text-muted-foreground">{t(language, "Note", "नोट")}</p>
                <p className="text-sm text-foreground mt-1 whitespace-pre-wrap">
                  {selected.note?.trim() ? selected.note : t(language, "No note provided.", "कुनै नोट छैन।")}
                </p>
              </div>
            </div>

            <div className="p-5 border-t border-border flex flex-wrap gap-2 justify-end">
              {selected.status === "PENDING" && (
                <>
                  <button
                    onClick={() => changeStatus(selected, "ACCEPTED")}
                    disabled={updatingId === selected.id}
                    className="flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#166534] hover:bg-[#14532d] text-white text-sm font-medium disabled:opacity-60"
                  >
                    {updatingId === selected.id ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}
                    {t(language, "Accept", "स्वीकार गर्नुहोस्")}
                  </button>
                  <button
                    onClick={() => changeStatus(selected, "REJECTED")}
                    disabled={updatingId === selected.id}
                    className="flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#FEE2E2] text-[#DC2626] hover:bg-[#FECACA] text-sm font-medium disabled:opacity-60"
                  >
                    {updatingId === selected.id ? <Loader2 className="w-4 h-4 animate-spin" /> : <X className="w-4 h-4" />}
                    {t(language, "Reject", "अस्वीकार गर्नुहोस्")}
                  </button>
                </>
              )}
              {selected.status === "ACCEPTED" && (
                <button
                  onClick={() => {
                    setSelectedId(null);
                    openFinishDialog(selected);
                  }}
                  disabled={updatingId === selected.id}
                  className="flex items-center gap-1.5 px-4 py-2 rounded-lg bg-primary/10 text-foreground hover:bg-blue-200 text-sm font-medium disabled:opacity-60"
                >
                  {updatingId === selected.id ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCheck className="w-4 h-4" />}
                  {t(language, "Finish & charge", "समाप्त र भुक्तानी")}
                </button>
              )}
              {(selected.status === "PENDING" || selected.status === "ACCEPTED") && (
                <button
                  type="button"
                  onClick={() => {
                    const target = selected;
                    setSelectedId(null);
                    openRescheduleDialog(target);
                  }}
                  className="flex items-center gap-1.5 px-4 py-2 rounded-lg border border-border text-foreground hover:bg-muted/40 text-sm font-medium"
                >
                  <CalendarClock className="w-4 h-4" />
                  {t(language, "Reschedule", "मिति सार्नुहोस्")}
                </button>
              )}
              {(selected.status === "PENDING" || selected.status === "ACCEPTED") && (
                <button
                  onClick={() => changeStatus(selected, "CANCELLED")}
                  disabled={updatingId === selected.id}
                  className="flex items-center gap-1.5 px-4 py-2 rounded-lg border border-border text-muted-foreground hover:text-[#DC2626] hover:border-[#FECACA] text-sm font-medium disabled:opacity-60"
                >
                  {updatingId === selected.id ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
                  {t(language, "Cancel", "रद्द गर्नुहोस्")}
                </button>
              )}
              <button
                type="button"
                onClick={() => setSelectedId(null)}
                className="px-4 py-2 rounded-lg border border-border text-foreground hover:bg-muted/40 text-sm font-medium"
              >
                {t(language, "Close", "बन्द गर्नुहोस्")}
              </button>
            </div>
          </div>
        </div>
      )}

      {finishDialog && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/40 p-0 sm:p-4"
          onClick={() => setFinishDialog(null)}
          role="dialog"
          aria-modal="true"
        >
          <div
            className="w-full sm:max-w-lg bg-card rounded-t-2xl sm:rounded-2xl border border-border shadow-xl max-h-[90vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-4 p-5 border-b border-border">
              <div>
                <p className="text-xs font-medium text-primary-text uppercase tracking-wide flex items-center gap-1.5">
                  <Receipt className="w-3.5 h-3.5" />
                  {t(language, "Finish booking & collect payment", "बुकिङ समाप्त र भुक्तानी")}
                </p>
                <h2 className="text-lg font-bold text-foreground mt-1">
                  {finishDialog.booking.contactName} · {bookingServiceName(finishDialog.booking)}
                </h2>
                <p className="text-xs text-muted-foreground mt-0.5">
                  {finishDialog.booking.bookingDate} · {formatRange(finishDialog.booking)} ·{" "}
                  {t(language, `Scheduled ${finishDialog.booking.durationMinutes} min`, `निर्धारित ${finishDialog.booking.durationMinutes} मिनेट`)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setFinishDialog(null)}
                className="w-9 h-9 rounded-lg border border-border flex items-center justify-center text-muted-foreground hover:bg-muted/40 shrink-0"
                aria-label={t(language, "Close", "बन्द गर्नुहोस्")}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4">
              <div className="rounded-xl bg-muted/40 p-3 grid grid-cols-2 gap-3 text-sm">
                <div>
                  <p className="text-xs text-muted-foreground">{t(language, "Full amount", "पूरा रकम")}</p>
                  <p className="font-semibold text-foreground mt-0.5">
                    {formatCurrency(Number(finishDialog.booking.amount ?? 0), currency)}
                  </p>
                </div>
                <div>
                  <label className="text-xs text-muted-foreground block" htmlFor="used-minutes">
                    {t(language, "Minutes used", "प्रयोग गरिएको मिनेट")}
                  </label>
                  <input
                    id="used-minutes"
                    type="number"
                    min={0}
                    max={finishDialog.booking.durationMinutes}
                    value={finishDialog.usedMinutes}
                    onChange={(e) =>
                      setFinishDialog((prev) =>
                        prev
                          ? {
                              ...prev,
                              usedMinutes: Math.min(
                                prev.booking.durationMinutes,
                                Math.max(0, Math.floor(Number(e.target.value) || 0))
                              ),
                            }
                          : null
                      )
                    }
                    className="mt-0.5 w-full rounded-lg border border-border bg-card px-2 py-1 text-sm font-semibold text-foreground"
                  />
                </div>
              </div>

              <div className="space-y-2">
                <button
                  type="button"
                  onClick={() => setFinishDialog((prev) => (prev ? { ...prev, chargeMode: "FULL" } : null))}
                  className={`w-full text-left rounded-xl border p-3 transition-colors ${
                    finishDialog.chargeMode === "FULL"
                      ? "border-primary bg-primary/5"
                      : "border-border hover:bg-muted/40"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-sm text-foreground">
                      {t(language, "Charge full amount", "पूरा रकम लिनुहोस्")}
                    </span>
                    <span className="font-bold text-primary-text">
                      {formatCurrency(Number(finishDialog.booking.amount ?? 0), currency)}
                    </span>
                  </div>
                  <p className="text-xs text-muted-foreground mt-1">
                    {t(language, "Normal completion — no discount.", "सामान्य समाप्ति — कुनै छुट छैन।")}
                  </p>
                </button>

                <button
                  type="button"
                  disabled={!finishQuote}
                  onClick={() =>
                    setFinishDialog((prev) => (prev ? { ...prev, chargeMode: "EARLY_DISCOUNT" } : null))
                  }
                  className={`w-full text-left rounded-xl border p-3 transition-colors disabled:opacity-50 ${
                    finishDialog.chargeMode === "EARLY_DISCOUNT"
                      ? "border-primary bg-primary/5"
                      : "border-border hover:bg-muted/40"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-sm text-foreground">
                      {t(language, "Ended early — apply discount", "चाँडो सकियो — छुट लागू गर्नुहोस्")}
                    </span>
                    {finishQuote && (
                      <span className="font-bold text-[#15803D]">
                        {formatCurrency(finishQuote.payableAmount, currency)}
                      </span>
                    )}
                  </div>
                  {finishQuote ? (
                    <div className="text-xs text-muted-foreground mt-1 space-y-0.5">
                      <p>
                        {t(
                          language,
                          `${finishQuote.remainingMinutes} min unused → unused amount ${formatCurrency(finishQuote.unusedAmount, currency)} → half as discount ${formatCurrency(finishQuote.discountAmount, currency)}`,
                          `${finishQuote.remainingMinutes} मिनेट बाँकी → बाँकी रकम ${formatCurrency(finishQuote.unusedAmount, currency)} → आधा छुट ${formatCurrency(finishQuote.discountAmount, currency)}`
                        )}
                      </p>
                      <p className="font-semibold text-[#B45309]">
                        {finishQuote.discountPercent}% {t(language, "discount", "छुट")} ·{" "}
                        {t(language, "Payable", "तिर्नुपर्ने")} {formatCurrency(finishQuote.payableAmount, currency)}
                      </p>
                    </div>
                  ) : (
                    <p className="text-xs text-muted-foreground mt-1">
                      {t(language, "Enter fewer minutes than scheduled to calculate an early-finish discount.", "छुट गणना गर्न निर्धारित समयभन्दा कम मिनेट लेख्नुहोस्।")}
                    </p>
                  )}
                </button>
              </div>
            </div>

            <div className="p-5 border-t border-border flex flex-wrap gap-2 justify-end">
              <button
                type="button"
                onClick={() => setFinishDialog(null)}
                className="px-4 py-2 rounded-lg border border-border text-foreground hover:bg-muted/40 text-sm font-medium"
              >
                {t(language, "Cancel", "रद्द गर्नुहोस्")}
              </button>
              <button
                type="button"
                onClick={confirmFinish}
                disabled={updatingId === finishDialog.booking.id || (finishDialog.chargeMode === "EARLY_DISCOUNT" && !finishQuote)}
                className="flex items-center gap-2 px-4 py-2 rounded-lg bg-primary text-primary-foreground hover:bg-primary/90 text-sm font-semibold disabled:opacity-50"
              >
                {updatingId === finishDialog.booking.id ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCheck className="w-4 h-4" />}
                {t(
                  language,
                  `Complete & record ${formatCurrency(finishDialog.chargeMode === "EARLY_DISCOUNT" && finishQuote ? finishQuote.payableAmount : Number(finishDialog.booking.amount ?? 0), currency)}`,
                  `सम्पन्न गर्नुहोस् र ${formatCurrency(finishDialog.chargeMode === "EARLY_DISCOUNT" && finishQuote ? finishQuote.payableAmount : Number(finishDialog.booking.amount ?? 0), currency)} अभिलेख गर्नुहोस्`
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {formDialog && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/40 p-0 sm:p-4"
          onClick={() => !formSaving && setFormDialog(null)}
          role="dialog"
          aria-modal="true"
        >
          <div
            className="w-full sm:max-w-lg bg-card rounded-t-2xl sm:rounded-2xl border border-border shadow-xl max-h-[90vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-4 p-5 border-b border-border">
              <div>
                <p className="text-xs font-medium text-primary-text uppercase tracking-wide flex items-center gap-1.5">
                  <CalendarClock className="w-3.5 h-3.5" />
                  {formDialog.mode === "create"
                    ? t(language, "Walk-in booking", "प्रत्यक्ष बुकिङ")
                    : t(language, "Reschedule booking", "बुकिङ मिति सार्नुहोस्")}
                </p>
                <h2 className="text-lg font-bold text-foreground mt-1">
                  {formDialog.mode === "create"
                    ? t(language, "Create a booking for a guest", "पाहुनाका लागि बुकिङ बनाउनुहोस्")
                    : `${formDialog.booking.contactName} · ${bookingServiceName(formDialog.booking)}`}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setFormDialog(null)}
                disabled={formSaving}
                className="w-9 h-9 rounded-lg border border-border flex items-center justify-center text-muted-foreground hover:bg-muted/40 shrink-0 disabled:opacity-50"
                aria-label={t(language, "Close", "बन्द गर्नुहोस्")}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-3">
              {formDialog.mode === "create" && (
                <>
                  <div>
                    <label className="text-xs font-medium text-muted-foreground block mb-1" htmlFor="booking-service">
                      {t(language, "Service", "सेवा")} *
                    </label>
                    <select
                      id="booking-service"
                      value={form.serviceId}
                      onChange={(e) => {
                        const svc = bookableServices.find((s) => s.id === e.target.value);
                        setForm((prev) => ({
                          ...prev,
                          serviceId: e.target.value,
                          planId: "",
                          durationMinutes: svc?.slotDurationMinutes ?? 60,
                          selectedResourceId: "",
                        }));
                      }}
                      className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground"
                    >
                      {bookableServices.map((s) => (
                        <option key={s.id} value={s.id}>{s.name}</option>
                      ))}
                    </select>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="text-xs font-medium text-muted-foreground block mb-1" htmlFor="booking-contact-name">
                        {t(language, "Guest name", "पाहुनाको नाम")} *
                      </label>
                      <input
                        id="booking-contact-name"
                        value={form.contactName}
                        onChange={(e) => setForm((prev) => ({ ...prev, contactName: e.target.value }))}
                        maxLength={80}
                        className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground"
                      />
                    </div>
                    <div>
                      <label className="text-xs font-medium text-muted-foreground block mb-1" htmlFor="booking-contact-phone">
                        {t(language, "Phone", "फोन")} *
                      </label>
                      <input
                        id="booking-contact-phone"
                        value={form.contactPhone}
                        onChange={(e) => setForm((prev) => ({ ...prev, contactPhone: e.target.value }))}
                        maxLength={30}
                        className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground"
                      />
                    </div>
                  </div>
                </>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-medium text-muted-foreground block mb-1" htmlFor="booking-date">
                    {t(language, "Start date", "सुरु मिति")} *
                  </label>
                  <input
                    id="booking-date"
                    type="date"
                    value={form.bookingDate}
                    onChange={(e) => setForm((prev) => ({ ...prev, bookingDate: e.target.value }))}
                    className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground"
                  />
                </div>
                <div>
                  <label className="text-xs font-medium text-muted-foreground block mb-1" htmlFor="booking-start-time">
                    {t(language, "Start time", "सुरु समय")} *
                  </label>
                  <input
                    id="booking-start-time"
                    type="time"
                    value={form.startTime}
                    onChange={(e) => setForm((prev) => ({ ...prev, startTime: e.target.value }))}
                    className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground"
                  />
                </div>
              </div>

              {formDialog.mode === "create" && (selectedFormService?.plans ?? []).some((p) => p.isActive) && (
                <div>
                  <label className="text-xs font-medium text-muted-foreground block mb-1" htmlFor="booking-plan">
                    {t(language, "Plan", "योजना")}
                  </label>
                  <select
                    id="booking-plan"
                    value={form.planId}
                    onChange={(e) => {
                      const plan = selectedFormService?.plans?.find((p) => p.id === e.target.value);
                      setForm((prev) => ({
                        ...prev,
                        planId: e.target.value,
                        durationMinutes: plan?.durationMinutes ?? prev.durationMinutes,
                        endDate: "",
                      }));
                    }}
                    className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground"
                  >
                    <option value="">{t(language, "Standard slot", "सामान्य स्लट")}</option>
                    {(selectedFormService?.plans ?? [])
                      .filter((p) => p.isActive)
                      .map((p) => (
                        <option key={p.id} value={p.id}>{p.name} ({p.durationMinutes} min)</option>
                      ))}
                  </select>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-medium text-muted-foreground block mb-1" htmlFor="booking-duration">
                    {t(language, "Duration (minutes)", "अवधि (मिनेट)")}
                  </label>
                  <input
                    id="booking-duration"
                    type="number"
                    min={15}
                    max={form.endDate ? 525600 : 1440}
                    step={15}
                    disabled={Boolean(form.planId) || Boolean(form.endDate)}
                    value={form.durationMinutes}
                    onChange={(e) => setForm((prev) => ({ ...prev, durationMinutes: Number(e.target.value) || 0 }))}
                    className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground disabled:opacity-60"
                  />
                </div>
                <div>
                  <label className="text-xs font-medium text-muted-foreground block mb-1" htmlFor="booking-guests">
                    {t(language, "Guests", "पाहुना")}
                  </label>
                  <input
                    id="booking-guests"
                    type="number"
                    min={1}
                    max={500}
                    value={form.guests}
                    onChange={(e) => setForm((prev) => ({ ...prev, guests: Number(e.target.value) || 1 }))}
                    className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-medium text-muted-foreground block mb-1" htmlFor="booking-end-date">
                    {t(language, "End date (multi-day)", "अन्त्य मिति (बहुदिन)")}
                  </label>
                  <input
                    id="booking-end-date"
                    type="date"
                    disabled={Boolean(form.planId)}
                    value={form.endDate}
                    onChange={(e) => setForm((prev) => ({ ...prev, endDate: e.target.value }))}
                    className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground disabled:opacity-60"
                  />
                </div>
                {form.endDate && (
                  <div>
                    <label className="text-xs font-medium text-muted-foreground block mb-1" htmlFor="booking-end-time">
                      {t(language, "End time", "अन्त्य समय")}
                    </label>
                    <input
                      id="booking-end-time"
                      type="time"
                      value={form.endTime}
                      onChange={(e) => setForm((prev) => ({ ...prev, endTime: e.target.value }))}
                      className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground"
                    />
                  </div>
                )}
              </div>

              {activeFormResources.length > 0 && (
                <div>
                  <label className="text-xs font-medium text-muted-foreground block mb-1" htmlFor="booking-resource">
                    {t(language, "Specific resource", "निर्दिष्ट स्थान")}
                  </label>
                  <select
                    id="booking-resource"
                    value={form.selectedResourceId}
                    onChange={(e) => setForm((prev) => ({ ...prev, selectedResourceId: e.target.value }))}
                    className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground"
                  >
                    <option value="">{t(language, "Auto-assign", "स्वतः छनोट")}</option>
                    {activeFormResources.map((r) => (
                      <option key={r.id} value={r.id}>{r.name} (cap {r.capacity})</option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <label className="text-xs font-medium text-muted-foreground block mb-1" htmlFor="booking-note">
                  {t(language, "Note", "नोट")}
                </label>
                <textarea
                  id="booking-note"
                  rows={2}
                  maxLength={500}
                  value={form.note}
                  onChange={(e) => setForm((prev) => ({ ...prev, note: e.target.value }))}
                  className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground"
                />
              </div>

              {formDialog.mode === "create" && (
                <label className="flex items-center gap-2 text-sm text-foreground cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.confirmImmediately}
                    onChange={(e) => setForm((prev) => ({ ...prev, confirmImmediately: e.target.checked }))}
                  />
                  {t(language, "Confirm immediately (walk-in)", "तुरुन्त स्वीकार गर्नुहोस् (प्रत्यक्ष)")}
                </label>
              )}

              {formError && (
                <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-[#DC2626]">{formError}</p>
              )}
            </div>

            <div className="p-5 border-t border-border flex flex-wrap gap-2 justify-end">
              <button
                type="button"
                onClick={() => setFormDialog(null)}
                disabled={formSaving}
                className="px-4 py-2 rounded-lg border border-border text-foreground hover:bg-muted/40 text-sm font-medium disabled:opacity-50"
              >
                {t(language, "Cancel", "रद्द गर्नुहोस्")}
              </button>
              <button
                type="button"
                onClick={submitForm}
                disabled={
                  formSaving ||
                  (formDialog.mode === "create" &&
                    (!form.serviceId || !form.contactName.trim() || !form.contactPhone.trim())) ||
                  !form.bookingDate ||
                  !form.startTime ||
                  (!form.endDate && form.durationMinutes < 15)
                }
                className="flex items-center gap-2 px-4 py-2 rounded-lg bg-primary text-primary-foreground hover:bg-primary/90 text-sm font-semibold disabled:opacity-50"
              >
                {formSaving && <Loader2 className="w-4 h-4 animate-spin" />}
                {formDialog.mode === "create"
                  ? t(language, "Create booking", "बुकिङ बनाउनुहोस्")
                  : t(language, "Save new time", "नयाँ समय सुरक्षित गर्नुहोस्")}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
