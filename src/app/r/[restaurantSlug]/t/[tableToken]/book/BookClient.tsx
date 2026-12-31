"use client";

import * as React from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { t, orderStatusLabel } from "@/lib/i18n";
import { useToast } from "@/components/ui/toast";
import { useCustomerLanguage, LanguageToggle } from "@/hooks/use-customer-lang";
import { bookingServiceName, bookingServiceType, minutesToLabel, restaurantDate, timeOptions } from "@/lib/booking-time";
import { ArrowLeft, BedDouble, Waves, Gamepad2, Mountain, Package, Loader2, CalendarDays, Users, Phone, StickyNote, History, Info, BadgeCheck } from "lucide-react";

interface Restaurant {
  id: string;
  name: string;
  slug: string;
  currency: string;
  language?: string;
}

interface ServicePlan {
  id: string;
  name: string;
  durationMinutes: number;
  price: string;
  sortOrder: number;
  isActive: boolean;
}

interface ServiceResource {
  id: string;
  name: string;
  capacity: number;
}

interface Service {
  id: string;
  name: string;
  type: "ROOM" | "POOL" | "TABLE_GAME" | "ADVENTURE" | "OTHER";
  bookingModel?: string;
  description: string | null;
  price: string;
  imageUrl: string | null;
  capacity: number;
  venueCount: number;
  minQuantity?: number;
  maxQuantity?: number;
  bufferMinutes?: number;
  allowSeatSelection?: boolean;
  seatsJson?: string[] | null;
  slotDurationMinutes: number;
  openingMinutes: number;
  closingMinutes: number;
  isBookable: boolean;
  plans?: ServicePlan[];
  resources?: ServiceResource[];
}

interface Slot {
  startMinutes: number;
  endMinutes: number;
  startLabel: string;
  endLabel: string;
  bookedVenues: number;
  venueCount: number;
  remainingVenues: number;
  bookedGuests: number;
  maxGuests: number;
  busyResourceIds?: string[];
  takenSeats?: string[];
  isFull: boolean;
  isPast: boolean;
}

interface SlotSummary {
  totalSlots: number;
  fullSlots: number;
  freeSlots: number;
  venueCount: number;
  capacity: number;
  maxGuests: number;
  bookedGuests: number;
  unitEn: string;
  unitNep: string;
  ruleEn: string;
  ruleNep: string;
}

interface MyBooking {
  id: string;
  contactName: string;
  contactPhone: string;
  bookingDate: string;
  startMinutes: number;
  durationMinutes: number;
  guests: number;
  status: string;
  planName: string | null;
  amount: string | null;
  service?: { name: string; type: string } | null;
  serviceName?: string | null;
}

interface Props {
  restaurant: Restaurant;
  tableToken?: string;
  sessionId?: string | null;
  services: Service[];
  enabled: boolean;
  publicMode?: boolean;
  /** Resort accounts are display-only: services are shown but cannot be booked. */
  readOnly?: boolean;
  /** Preselect a service, e.g. when a service-specific QR code is scanned. */
  initialServiceId?: string | null;
}

function typeIcon(type: string) {
  switch (type) {
    case "ROOM": return BedDouble;
    case "POOL": return Waves;
    case "TABLE_GAME": return Gamepad2;
    case "ADVENTURE": return Mountain;
    default: return Package;
  }
}

function timeLabel(minutes: number): string {
  return minutesToLabel(minutes);
}

export default function BookClient({ restaurant, tableToken = "", sessionId = null, services, enabled, publicMode = false, readOnly = false, initialServiceId = null }: Props) {
  const params = useParams();
  const router = useRouter();
  const { toast } = useToast();
  const [lang, setLang] = useCustomerLanguage(restaurant.id, restaurant.language ?? "EN");
  const baseUrl = publicMode ? `/r/${params.restaurantSlug}` : `/r/${params.restaurantSlug}/t/${params.tableToken}`;

  // A service-specific QR code opens /book?service=<id>; start on that service's
  // form instead of the catalogue. Seeded lazily so no setState-in-effect is
  // needed for the initial selection.
  const initialService = React.useMemo(
    () =>
      initialServiceId
        ? services.find((service) => service.id === initialServiceId) ?? null
        : null,
    [initialServiceId, services]
  );
  const initialPlan = React.useMemo(
    () => initialService?.plans?.find((plan) => plan.isActive) ?? null,
    [initialService]
  );

  const [selected, setSelected] = React.useState<Service | null>(initialService);
  const [selectedPlanId, setSelectedPlanId] = React.useState<string | null>(initialPlan?.id ?? null);
  const [date, setDate] = React.useState(() => restaurantDate());
  const [endDate, setEndDate] = React.useState<string>(() => {
    const d = new Date(`${restaurantDate()}T00:00:00.000Z`);
    d.setUTCDate(d.getUTCDate() + 1);
    return d.toISOString().slice(0, 10);
  });
  const [slots, setSlots] = React.useState<Slot[]>([]);
  const [slotSummary, setSlotSummary] = React.useState<SlotSummary | null>(null);
  const [rangeConflicts, setRangeConflicts] = React.useState<{ busyResourceIds: string[]; takenSeats: string[] }>({
    busyResourceIds: [],
    takenSeats: [],
  });
  const [slotsLoading, setSlotsLoading] = React.useState(false);
  const [chosenSlot, setChosenSlot] = React.useState<Slot | null>(null);
  const [selectedResourceId, setSelectedResourceId] = React.useState<string>("");
  const [selectedSeats, setSelectedSeats] = React.useState<string[]>([]);
  const [holdExpiresAt, setHoldExpiresAt] = React.useState<string | null>(null);
  const holdSessionKeyRef = React.useRef<string>("");
  const [startMinutes, setStartMinutes] = React.useState<number | null>(
    initialService?.openingMinutes ?? null
  );
  const [endMinutes, setEndMinutes] = React.useState<number | null>(() => {
    if (!initialService) return null;
    const duration =
      initialPlan && initialPlan.durationMinutes < 1440
        ? initialPlan.durationMinutes
        : initialService.slotDurationMinutes;
    return Math.min(
      initialService.openingMinutes + Math.max(30, duration),
      initialService.closingMinutes
    );
  });
  const [guests, setGuests] = React.useState(
    initialService ? Math.max(initialService.minQuantity ?? 1, Math.min(2, initialService.capacity)) : 2
  );
  const [name, setName] = React.useState("");
  const [phone, setPhone] = React.useState("");
  const [note, setNote] = React.useState("");
  const [submitting, setSubmitting] = React.useState(false);

  const [myBookings, setMyBookings] = React.useState<MyBooking[]>([]);
  const [phoneShown, setPhoneShown] = React.useState("");
  const [searching, setSearching] = React.useState(false);

  const activePlans = React.useMemo(
    () => (selected?.plans ?? []).filter((p) => p.isActive),
    [selected]
  );
  const chosenPlan = activePlans.find((p) => p.id === selectedPlanId) ?? null;
  // Plans longer than a day are memberships: no hourly slot is picked.
  const isLongPlan = (chosenPlan?.durationMinutes ?? 0) > 1440;
  const isMultiDay = !isLongPlan && (selected?.bookingModel === "MULTI_DAY" || selected?.type === "ROOM");
  const serviceReadOnly = readOnly || (selected ? !selected.isBookable : false);
  const nightsCount = React.useMemo(() => {
    if (!isMultiDay) return 1;
    const s = new Date(`${date}T00:00:00.000Z`).getTime();
    const e = new Date(`${endDate}T00:00:00.000Z`).getTime();
    return Math.max(1, Math.round((e - s) / 86_400_000));
  }, [isMultiDay, date, endDate]);
  const currentPrice = chosenPlan
    ? Number(chosenPlan.price)
    : Number(selected?.price ?? 0) * (isMultiDay ? nightsCount : 1);
  const planDays = chosenPlan ? Math.round(chosenPlan.durationMinutes / 1440) : 0;

  const isRoom = selected?.type === "ROOM";
  const serviceResources = React.useMemo(() => selected?.resources ?? [], [selected]);
  const seatOptions = React.useMemo(
    () => (selected?.allowSeatSelection && Array.isArray(selected?.seatsJson) ? selected.seatsJson : []),
    [selected]
  );
  const minGuests = Math.max(1, selected?.minQuantity ?? 1);
  const maxGuests = Math.min(selected?.capacity ?? 500, selected?.maxQuantity ?? 500);
  const openingMinutes = selected?.openingMinutes ?? 0;
  const closingMinutes = selected?.closingMinutes ?? 1440;
  // Plans shorter than a day have a fixed duration, so the end time follows the
  // start time instead of being picked freely.
  const fixedPlanDuration = chosenPlan && chosenPlan.durationMinutes < 1440 ? chosenPlan.durationMinutes : null;

  const startOptions = React.useMemo(
    () => timeOptions(openingMinutes, Math.max(openingMinutes, closingMinutes - 30), 15),
    [openingMinutes, closingMinutes]
  );
  const endOptions = React.useMemo(() => {
    if (startMinutes == null) return [];
    if (fixedPlanDuration) {
      const fixedEnd = startMinutes + fixedPlanDuration;
      return fixedEnd <= closingMinutes ? [fixedEnd] : [];
    }
    return timeOptions(startMinutes + 30, closingMinutes, 15);
  }, [startMinutes, fixedPlanDuration, closingMinutes]);

  const planFitsHours =
    fixedPlanDuration == null ||
    (startMinutes != null && startMinutes + fixedPlanDuration <= closingMinutes);

  // Show fullness for the customer's custom start/end selection even when it
  // does not line up exactly with a preset slot button.
  const customRangeFull = React.useMemo(() => {
    if (isRoom || isLongPlan || startMinutes == null || endMinutes == null) return false;
    return slots.some(
      (s) =>
        (s.isFull || s.isPast) &&
        s.startMinutes < endMinutes &&
        s.endMinutes > startMinutes
    );
  }, [isRoom, isLongPlan, startMinutes, endMinutes, slots]);

  const timeSelectionValid = isLongPlan
    ? true
    : isMultiDay
    ? endDate > date
    : isRoom
    ? !!chosenSlot && !chosenSlot.isFull && !chosenSlot.isPast
    : startMinutes != null &&
      endMinutes != null &&
      planFitsHours &&
      !customRangeFull &&
      startMinutes >= openingMinutes &&
      endMinutes <= closingMinutes &&
      endMinutes - startMinutes >= 30;

  const ensureHoldSessionKey = React.useCallback(() => {
    if (!holdSessionKeyRef.current) {
      holdSessionKeyRef.current =
        typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? `hold-${crypto.randomUUID()}`
          : `hold-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    }
    return holdSessionKeyRef.current;
  }, []);

  const releaseHold = React.useCallback(async () => {
    if (!holdSessionKeyRef.current) return;
    const key = holdSessionKeyRef.current;
    setHoldExpiresAt(null);
    const qs = new URLSearchParams({
      sessionKey: key,
      ...(publicMode ? { slug: restaurant.slug } : { token: tableToken }),
    });
    await fetch(`/api/customer/bookings/hold?${qs.toString()}`, {
      method: "DELETE",
    }).catch(() => {});
  }, [publicMode, restaurant.slug, tableToken]);

  const loadSlots = React.useCallback(async (
    serviceId: string,
    forDate: string,
    extra?: { startMinutes?: number; durationMinutes?: number; endDate?: string; endMinutes?: number }
  ) => {
    setSlotsLoading(true);
    setChosenSlot(null);
    try {
      const qs = new URLSearchParams({
        ...(publicMode ? { slug: restaurant.slug } : { token: tableToken }),
        serviceId,
        date: forDate,
      });
      if (extra?.startMinutes != null) qs.set("startMinutes", String(extra.startMinutes));
      if (extra?.durationMinutes != null) qs.set("durationMinutes", String(extra.durationMinutes));
      if (extra?.endDate) qs.set("endDate", extra.endDate);
      if (extra?.endMinutes != null) qs.set("endMinutes", String(extra.endMinutes));
      if (holdSessionKeyRef.current) qs.set("holdSessionKey", holdSessionKeyRef.current);

      const res = await fetch(`/api/customer/bookings/availability?${qs.toString()}`, { cache: "no-store" });
      if (!res.ok) throw new Error();
      const data = await res.json();
      setSlots(data.slots ?? []);
      setSlotSummary(data.summary ?? null);
      if (data.rangeConflicts) setRangeConflicts(data.rangeConflicts);
      else setRangeConflicts({ busyResourceIds: [], takenSeats: [] });
    } catch {
      setSlots([]);
      setSlotSummary(null);
      toast({ title: t(lang, "Could not load slots", "स्लट लोड गर्न सकिएन"), variant: "destructive" });
    } finally {
      setSlotsLoading(false);
    }
  }, [publicMode, restaurant.slug, tableToken, lang, toast]);

  const selectService = (s: Service) => {
    void releaseHold();
    const firstPlan = s.plans?.find((p) => p.isActive) ?? null;
    setSelected(s);
    setSelectedPlanId(firstPlan?.id ?? null);
    setSelectedResourceId("");
    setSelectedSeats([]);
    setGuests(Math.max(s.minQuantity ?? 1, Math.min(2, s.capacity)));
    setChosenSlot(null);
    const duration =
      firstPlan && firstPlan.durationMinutes < 1440 ? firstPlan.durationMinutes : s.slotDurationMinutes;
    setStartMinutes(s.openingMinutes);
    setEndMinutes(Math.min(s.openingMinutes + Math.max(30, duration), s.closingMinutes));
    const longPlan = (firstPlan?.durationMinutes ?? 0) > 1440;
    if (s.isBookable && !readOnly && !longPlan) {
      loadSlots(s.id, date, { startMinutes: s.openingMinutes, durationMinutes: duration });
    } else {
      setSlots([]);
      setSlotSummary(null);
    }
  };

  // Load availability for a QR-preselected service once, after mount. Deferred
  // a microtask so the effect never calls setState synchronously.
  React.useEffect(() => {
    if (!initialService?.isBookable || readOnly) return;
    if ((initialPlan?.durationMinutes ?? 0) > 1440) return;
    void Promise.resolve().then(() => loadSlots(initialService.id, date));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialService?.id]);

  const submitBooking = async () => {
    if (!selected || serviceReadOnly) return;

    let bookingStart: number;
    let bookingDuration: number;
    let bookingEndDate: string | undefined;
    let bookingEndMinutes: number | undefined;

    if (isLongPlan) {
      bookingStart = selected.openingMinutes;
      bookingDuration = chosenPlan!.durationMinutes;
    } else if (isMultiDay) {
      if (endDate <= date) {
        toast({ title: t(lang, "Check-out date must be after check-in", "चेक-आउट मिति चेक-इनपछि हुनुपर्छ"), variant: "destructive" });
        return;
      }
      bookingStart = selected.openingMinutes;
      bookingEndDate = endDate;
      bookingEndMinutes = selected.openingMinutes;
      bookingDuration = nightsCount * 1440;
    } else if (isRoom) {
      if (!chosenSlot) {
        toast({ title: t(lang, "Please pick a check-in time", "कृपया चेक-इन समय छान्नुहोस्"), variant: "destructive" });
        return;
      }
      bookingStart = chosenSlot.startMinutes;
      bookingDuration = chosenPlan?.durationMinutes ?? chosenSlot.endMinutes - chosenSlot.startMinutes;
    } else {
      if (startMinutes == null || endMinutes == null) {
        toast({ title: t(lang, "Choose a start and end time", "सुरु र अन्त्य समय छान्नुहोस्"), variant: "destructive" });
        return;
      }
      if (startMinutes < openingMinutes || endMinutes > closingMinutes) {
        toast({
          title: t(lang, "Time slot not available", "यो समय उपलब्ध छैन"),
          description: t(
            lang,
            `Please choose a custom time within the available slots (${minutesToLabel(openingMinutes)}–${minutesToLabel(closingMinutes)}).`,
            `कृपया उपलब्ध समयभित्रको आफ्नो समय छान्नुहोस् (${minutesToLabel(openingMinutes)}–${minutesToLabel(closingMinutes)})।`
          ),
          variant: "destructive",
        });
        return;
      }
      if (endMinutes - startMinutes < 30) {
        toast({
          title: t(lang, "End time must be after start time", "अन्त्य समय सुरु समयपछि हुनुपर्छ"),
          description: t(lang, "Bookings need at least 30 minutes.", "बुकिङ कम्तीमा ३० मिनेटको हुनुपर्छ।"),
          variant: "destructive",
        });
        return;
      }
      if (fixedPlanDuration && startMinutes + fixedPlanDuration > closingMinutes) {
        toast({
          title: t(lang, "This plan does not fit at that time", "यो योजना त्यो समयमा अट्दैन"),
          description: t(
            lang,
            `Pick an earlier start time so the ${Math.round(fixedPlanDuration / 60)}h plan ends by ${minutesToLabel(closingMinutes)}.`,
            `${Math.round(fixedPlanDuration / 60)} घण्टाको योजना ${minutesToLabel(closingMinutes)} भित्र सकिन अगाडिको समय छान्नुहोस्।`
          ),
          variant: "destructive",
        });
        return;
      }
      bookingStart = startMinutes;
      bookingDuration = endMinutes - startMinutes;
    }

    if (seatOptions.length > 0 && selectedSeats.length === 0) {
      toast({ title: t(lang, "Please select your seat(s)", "कृपया सिट छान्नुहोस्"), variant: "destructive" });
      return;
    }

    if (!name.trim() || !phone.trim()) {
      toast({ title: t(lang, "Fill in name, phone and a time slot", "नाम, फोन र समय छान्नुहोस्"), variant: "destructive" });
      return;
    }
    setSubmitting(true);
    try {
      const commonPayload = {
        serviceId: selected.id,
        bookingDate: date,
        startMinutes: bookingStart,
        durationMinutes: bookingDuration,
        ...(bookingEndDate ? { endDate: bookingEndDate, endMinutes: bookingEndMinutes } : {}),
        contactName: name.trim(),
        contactPhone: phone.trim(),
        guests: seatOptions.length > 0 ? Math.max(guests, selectedSeats.length) : guests,
        note: note.trim() || undefined,
        planId: chosenPlan?.id,
        ...(selectedResourceId ? { selectedResourceId } : {}),
        ...(selectedSeats.length > 0 ? { seatNumbers: selectedSeats } : {}),
        ...(holdSessionKeyRef.current ? { holdSessionKey: holdSessionKeyRef.current } : {}),
      };
      const res = await fetch("/api/customer/bookings" + (publicMode ? "/public" : ""), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(publicMode
          ? { slug: restaurant.slug, ...commonPayload }
          : { token: tableToken, sessionId: sessionId ?? undefined, ...commonPayload }),
      });
      if (res.ok) {
        toast({
          title: t(lang, "Booking requested!", "बुकिङ अनुरोध भयो!"),
          variant: "success",
          description: t(
            lang,
            "We will call you shortly to confirm your booking.",
            "तपाईंको बुकिङ पुष्टि गर्न हामी चाँडै फोन गर्नेछौं।"
          ),
        });
        // Send the guest back to the menu with a persistent confirmation
        // banner; the toast lives in the root layout and shows immediately.
        router.push(`${baseUrl}?booked=1`);
      } else {
        const err = await res.json().catch(() => ({}));
        const conflict = res.status === 409;
        toast({
          title: conflict
            ? t(lang, "Time slot not available", "यो समय उपलब्ध छैन")
            : t(lang, "Could not book", "बुक गर्न सकिएन"),
          variant: "destructive",
          description:
            typeof err.error === "string"
              ? err.error
              : t(
                  lang,
                  "Please choose another time within the available slots.",
                  "कृपया उपलब्ध समयभित्र अर्को समय छान्नुहोस्।"
                ),
        });
        // Another guest may have taken this range while the form was open.
        // Refresh so the stale preset slot disappears from the list.
        if (conflict) {
          await loadSlots(selected.id, date);
        }
      }
    } catch {
      toast({ title: t(lang, "Something went wrong", "केही गलत भयो"), variant: "destructive" });
    } finally {
      setSubmitting(false);
    }
  };

  const searchBookings = async () => {
    if (!phone.trim()) return;
    setSearching(true);
    setPhoneShown(phone.trim());
    try {
      const query = publicMode
        ? `/api/customer/bookings/public?slug=${restaurant.slug}&phone=${encodeURIComponent(phone.trim())}`
        : `/api/customer/bookings?token=${tableToken}&phone=${encodeURIComponent(phone.trim())}`;
      const res = await fetch(query, { cache: "no-store" });
      if (!res.ok) throw new Error();
      setMyBookings(await res.json());
    } catch {
      toast({ title: t(lang, "Could not load your bookings", "तपाईंका बुकिङहरू लोड गर्न सकिएन"), variant: "destructive" });
    } finally {
      setSearching(false);
    }
  };

  if (!enabled && !readOnly) {
    return (
      <div className="min-h-screen bg-muted flex flex-col items-center justify-center p-6 text-center">
        <Package className="w-12 h-12 text-[#B45309] mb-4" />
        <h1 className="text-2xl font-bold text-foreground">{t(lang, "Bookings unavailable", "बुकिङ उपलब्ध छैन")}</h1>
        <p className="text-muted-foreground mt-2 max-w-sm">{t(lang, "This restaurant does not offer online bookings right now.", "यो रेस्टुरेन्टले अहिले अनलाइन बुकिङ सुविधा दिँदैन।")}</p>
        <Link href={baseUrl} className="mt-6 inline-flex items-center gap-2 text-sm font-medium text-primary-text hover:underline">
          <ArrowLeft className="w-4 h-4" /> {t(lang, "Back to menu", "मेनुमा फर्कनुहोस्")}
        </Link>
      </div>
    );
  }

  return (
    <div className="min-h-screen customer-surface pb-[calc(4rem+env(safe-area-inset-bottom))]">
      <header className="sticky top-0 z-30 border-b border-border/70 bg-card/95 backdrop-blur-xl px-4 py-3 flex items-center gap-3">
        <Link href={baseUrl} aria-label={t(lang, "Back", "पछाडि")} className="w-10 h-10 rounded-full border border-border bg-card flex items-center justify-center text-muted-foreground hover:bg-muted transition-colors">
          <ArrowLeft className="w-4 h-4" />
        </Link>
        <div className="flex-1 min-w-0">
          <p className="text-[10px] uppercase tracking-[0.18em] text-primary-text font-semibold truncate">{restaurant.name}</p>
          <p className="text-lg font-bold text-foreground truncate leading-tight">{t(lang, "Book an appointment", "अपोइन्टमेन्ट बुक गर्नुहोस्")}</p>
        </div>
        <LanguageToggle lang={lang} onChange={() => setLang(lang === "EN" ? "NEP" : "EN")} variant="light" />
      </header>

      <main className="max-w-5xl mx-auto px-4 sm:px-6 pt-6 sm:pt-8 space-y-6">
        {/* Read-only / information-only notice */}
        {readOnly && (
          <div className="rounded-2xl border border-teal-200 bg-teal-50 p-4 flex items-start gap-3">
            <Info className="w-5 h-5 text-teal-600 shrink-0 mt-0.5" />
            <div>
              <p className="font-semibold text-teal-800">{t(lang, "Information only", "जानकारी मात्र")}</p>
              <p className="text-sm text-teal-700 mt-0.5">
                {t(
                  lang,
                  "These services are shared for browsing only. Please contact the business to reserve.",
                  "यी सेवाहरू हेर्नका लागि मात्र राखिएका छन्। आरक्षणका लागि व्यवसायमा सम्पर्क गर्नुहोस्।"
                )}
              </p>
            </div>
          </div>
        )}

        {/* Service list */}
        {!selected ? (
          <>
            {services.length === 0 ? (
              <div className="bg-card rounded-2xl border border-border p-10 text-center text-sm text-muted-foreground">
                {t(lang, "No services available right now.", "अहिले कुनै सेवा उपलब्ध छैन।")}
              </div>
            ) : (
              <div className="grid gap-4 sm:grid-cols-2">
                {services.map((s) => {
                  const Icon = typeIcon(s.type);
                  const infoOnly = readOnly || !s.isBookable;
                  const plans = (s.plans ?? []).filter((p) => p.isActive);
                  const fromPrice = plans.length ? Math.min(...plans.map((p) => Number(p.price))) : Number(s.price);
                  return (
                    <button
                      key={s.id}
                      onClick={() => selectService(s)}
                      className="group overflow-hidden text-left bg-card rounded-3xl border border-border hover:border-primary/35 hover:shadow-lg hover:-translate-y-0.5 transition-all"
                    >
                      <div className="h-36 sm:h-40 bg-gradient-to-br from-primary/15 via-primary/8 to-muted text-primary-text flex items-center justify-center overflow-hidden">
                        {s.imageUrl ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={s.imageUrl} alt={s.name} className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.03]" />
                        ) : (
                          <Icon className="w-12 h-12" strokeWidth={1.5} />
                        )}
                      </div>
                      <div className="p-5">
                        <div className="flex items-center gap-2 flex-wrap">
                          <p className="text-lg font-bold text-foreground">{s.name}</p>
                          {infoOnly && (
                            <span className="text-[10px] px-2 py-0.5 rounded-full bg-teal-100 text-teal-700 font-semibold">
                              {t(lang, "Info only", "जानकारी")}
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-muted-foreground mt-1">
                          {t(lang, `${s.capacity} guests`, `${s.capacity} जना`)}
                          {plans.length > 0
                            ? ` · ${plans.length} ${t(lang, "plans", "योजना")}`
                            : ` · ${Math.round(s.slotDurationMinutes / 60)}h`}
                          {s.venueCount > 1 && ` · ${s.venueCount} ${t(lang, "at a time", "एकै समयमा")}`}
                        </p>
                        {s.description && <p className="text-sm text-muted-foreground mt-2 line-clamp-2">{s.description}</p>}
                        <div className="mt-4 pt-4 border-t border-border flex items-end justify-between">
                          <div>
                            {plans.length > 0 && <p className="text-[10px] uppercase tracking-wide text-muted-foreground">{t(lang, "from", "देखि")}</p>}
                            <span className="font-bold text-primary-text">{restaurant.currency} {fromPrice.toFixed(0)}</span>
                          </div>
                          <span className="text-sm font-semibold text-foreground">{t(lang, "Choose", "छान्नुहोस्")} →</span>
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </>
        ) : (
          <>
            {/* Service detail / booking form */}
            <div className="bg-card rounded-2xl border border-border p-5 space-y-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <button onClick={() => setSelected(null)} className="w-8 h-8 rounded-lg border border-border flex items-center justify-center text-muted-foreground hover:bg-muted/40">
                    <ArrowLeft className="w-4 h-4" />
                  </button>
                  <div>
                    <p className="font-semibold text-foreground">{selected.name}</p>
                    <p className="text-xs text-muted-foreground">
                      {restaurant.currency} {currentPrice.toFixed(2)}
                      {" · "}
                      {chosenPlan ? chosenPlan.name : `${Math.round(selected.slotDurationMinutes / 60)}h`}
                    </p>
                  </div>
                </div>
                <span className={`text-xs px-2 py-1 rounded-full font-medium ${
                  serviceReadOnly
                    ? "bg-teal-100 text-teal-700"
                    : selected.type === "ROOM"
                    ? "bg-primary/10 text-primary-text"
                    : "bg-primary/10 text-primary-text"
                }`}>
                  {serviceReadOnly
                    ? t(lang, "Info only", "जानकारी")
                    : selected.type === "ROOM"
                    ? t(lang, "Stays", "बसाइ")
                    : t(lang, "Time slot", "समय स्लट")}
                </span>
              </div>

              {activePlans.length > 0 && (
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-muted-foreground flex items-center gap-1.5">
                    <BadgeCheck className="w-3.5 h-3.5" /> {t(lang, "Choose a plan", "योजना छान्नुहोस्")}
                  </label>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    {activePlans.map((p) => {
                      const active = p.id === selectedPlanId;
                      return (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => {
                            setSelectedPlanId(p.id);
                            setChosenSlot(null);
                            if (p.durationMinutes > 1440) {
                              setSlots([]);
                              return;
                            }
                            if (selected?.isBookable && !readOnly) {
                              loadSlots(selected.id, date);
                            }
                            if (selected) {
                              const start = startMinutes ?? selected.openingMinutes;
                              setStartMinutes(start);
                              setEndMinutes(Math.min(start + p.durationMinutes, selected.closingMinutes));
                            }
                          }}
                          className={`text-left rounded-xl border p-3 transition-colors ${
                            active
                              ? "border-orange-500 bg-muted"
                              : "border-border hover:border-orange-300"
                          }`}
                        >
                          <p className="font-semibold text-sm text-foreground">{p.name}</p>
                          <p className="text-xs text-primary-text font-medium">{restaurant.currency} {Number(p.price).toFixed(2)}</p>
                          <p className="text-[10px] text-muted-foreground">
                            {p.durationMinutes >= 1440
                              ? `${Math.round(p.durationMinutes / 1440)} ${t(lang, "days", "दिन")}`
                              : `${Math.round(p.durationMinutes / 60)}h`}
                          </p>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className={isMultiDay ? "grid grid-cols-1 sm:grid-cols-2 gap-3" : "space-y-1.5"}>
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-muted-foreground flex items-center gap-1.5">
                    <CalendarDays className="w-3.5 h-3.5" />
                    {isMultiDay ? t(lang, "Check-in date", "चेक-इन मिति") : isLongPlan ? t(lang, "Start date", "सुरु मिति") : t(lang, "Date", "मिति")}
                  </label>
                  <input
                    type="date"
                    value={date}
                    min={restaurantDate()}
                    onChange={(e) => {
                      const next = e.target.value;
                      setDate(next);
                      setChosenSlot(null);
                      if (endDate <= next) {
                        const d = new Date(`${next}T00:00:00.000Z`);
                        d.setUTCDate(d.getUTCDate() + 1);
                        setEndDate(d.toISOString().slice(0, 10));
                      }
                      if (selected && !isLongPlan) {
                        const duration =
                          chosenPlan && chosenPlan.durationMinutes < 1440
                            ? chosenPlan.durationMinutes
                            : selected.slotDurationMinutes;
                        setStartMinutes(selected.openingMinutes);
                        setEndMinutes(
                          Math.min(selected.openingMinutes + Math.max(30, duration), selected.closingMinutes)
                        );
                      }
                      if (selected?.isBookable && !readOnly && !isLongPlan) {
                        loadSlots(selected.id, next);
                      }
                    }}
                    className="w-full rounded-lg border border-border px-3 py-2 text-sm"
                  />
                </div>
                {isMultiDay && (
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium text-muted-foreground flex items-center gap-1.5">
                      <CalendarDays className="w-3.5 h-3.5" /> {t(lang, "Check-out date", "चेक-आउट मिति")} ({nightsCount} {t(lang, nightsCount === 1 ? "night" : "nights", "रात")})
                    </label>
                    <input
                      type="date"
                      value={endDate}
                      min={date}
                      onChange={(e) => {
                        const nextEnd = e.target.value;
                        setEndDate(nextEnd);
                        if (selected?.isBookable && !readOnly && nextEnd > date) {
                          loadSlots(selected.id, date, {
                            startMinutes: selected.openingMinutes,
                            durationMinutes: Math.max(1440, Math.round((new Date(`${nextEnd}T00:00:00.000Z`).getTime() - new Date(`${date}T00:00:00.000Z`).getTime()) / 60_000)),
                            endDate: nextEnd,
                            endMinutes: selected.openingMinutes,
                          });
                        }
                      }}
                      className="w-full rounded-lg border border-border px-3 py-2 text-sm"
                    />
                  </div>
                )}
              </div>

              {serviceReadOnly ? (
                <div className="rounded-xl bg-teal-50 border border-teal-200 p-4 text-sm text-teal-800 flex items-start gap-2">
                  <Info className="w-4 h-4 shrink-0 mt-0.5" />
                  <p>
                    {t(
                      lang,
                      "This service is listed for information only. Please contact us to reserve.",
                      "यो सेवा जानकारीका लागि मात्र हो। आरक्षणका लागि सम्पर्क गर्नुहोस्।"
                    )}
                  </p>
                </div>
              ) : (
                <>
                  {isLongPlan ? (
                    <div className="rounded-xl bg-muted border border-primary/20 p-4 text-sm text-[#B45309]">
                      {t(
                        lang,
                        `${chosenPlan!.name} membership starts on the selected date and runs for ${planDays} days.`,
                        `${chosenPlan!.name} सदस्यता छानिएको मितिबाट ${planDays} दिनसम्म चल्छ।`
                      )}
                    </div>
                  ) : isMultiDay ? (
                    <div className="rounded-xl bg-muted/50 border border-border p-4 text-sm space-y-1">
                      <p className="font-semibold text-foreground">
                        {t(lang, `Stay summary: ${date} → ${endDate} (${nightsCount} ${nightsCount === 1 ? "night" : "nights"})`, `बसाइ विवरण: ${date} → ${endDate} (${nightsCount} रात)`)}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {t(lang, `Check-in from ${minutesToLabel(selected.openingMinutes)} · Total ${restaurant.currency} ${currentPrice.toFixed(2)}`, `चेक-इन ${minutesToLabel(selected.openingMinutes)} बाट · कुल ${restaurant.currency} ${currentPrice.toFixed(2)}`)}
                      </p>
                      {endDate <= date && (
                        <p className="text-xs text-[#DC2626] font-medium">
                          {t(lang, "Check-out date must be after check-in date.", "चेक-आउट मिति चेक-इन मितिपछि हुनुपर्छ।")}
                        </p>
                      )}
                    </div>
                  ) : (
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <label className="text-xs font-medium text-muted-foreground">{t(lang, "Slots & occupancy", "स्लट र उपलब्धता")}</label>
                        {slotSummary && !slotsLoading && (
                          <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${
                            slotSummary.freeSlots === 0
                              ? "bg-[#FEE2E2] text-[#DC2626]"
                              : "bg-primary/10 text-primary-text"
                          }`}>
                            {t(
                              lang,
                              `${slotSummary.fullSlots} of ${slotSummary.totalSlots} slots full · ${slotSummary.bookedGuests}/${slotSummary.maxGuests} guests`,
                              `${slotSummary.totalSlots} मध्ये ${slotSummary.fullSlots} स्लट भरिए · ${slotSummary.bookedGuests}/${slotSummary.maxGuests} जना`
                            )}
                          </span>
                        )}
                      </div>
                      {slotSummary && (
                        <p className="text-[11px] text-muted-foreground">
                          {lang === "NE" ? slotSummary.ruleNep : slotSummary.ruleEn}
                        </p>
                      )}
                      {slotsLoading ? (
                        <div className="flex items-center justify-center py-6 text-muted-foreground"><Loader2 className="w-5 h-5 animate-spin" /></div>
                      ) : slots.length === 0 ? (
                        <p className="text-sm text-muted-foreground bg-muted/40 rounded-lg px-3 py-4 text-center">
                          {isRoom
                            ? t(lang, "No slots available on this date", "यस मितिमा कुनै स्लट उपलब्ध छैन")
                            : t(
                                lang,
                                "No preset slots on this date. You can still pick a custom time below.",
                                "यस मितिमा पूर्वनिर्धारित स्लट छैन। तल आफ्नो समय छान्न सक्नुहुन्छ।"
                              )}
                        </p>
                      ) : (
                        <div className="flex flex-wrap gap-2">
                          {slots.map((s) => {
                            const active = isRoom
                              ? chosenSlot?.startMinutes === s.startMinutes
                              : startMinutes === s.startMinutes && endMinutes === s.endMinutes;
                            const unavailable = s.isFull || s.isPast;
                            const fullText = s.isPast
                              ? t(lang, "Passed", "बित्यो")
                              : t(lang, "Full", "भरियो");
                            return (
                              <button
                                key={s.startMinutes}
                                type="button"
                                disabled={unavailable}
                                title={
                                  unavailable
                                    ? fullText
                                    : t(
                                        lang,
                                        `${s.remainingVenues} of ${s.venueCount} ${slotSummary?.unitEn ?? "slots"} left · ${s.bookedGuests}/${s.maxGuests} guests`,
                                        `${s.venueCount} मध्ये ${s.remainingVenues} खाली · ${s.bookedGuests}/${s.maxGuests} जना`
                                      )
                                }
                                onClick={() => {
                                  setChosenSlot(s);
                                  setStartMinutes(s.startMinutes);
                                  setEndMinutes(s.endMinutes);
                                }}
                                className={`px-3 py-1.5 rounded-lg text-sm font-medium border transition-colors ${
                                  unavailable
                                    ? "border-border bg-muted/60 text-muted-foreground/60 line-through cursor-not-allowed opacity-70"
                                    : active
                                    ? "bg-primary text-primary-foreground border-orange-500"
                                    : "border-border text-foreground hover:border-orange-300"
                                }`}
                              >
                                <span>{s.startLabel}–{s.endLabel}</span>
                                <span className={`ml-1.5 text-[10px] font-semibold ${
                                  unavailable ? "text-[#DC2626]" : s.remainingVenues <= 1 ? "text-[#B45309]" : "text-primary-text"
                                }`}>
                                  {unavailable
                                    ? fullText
                                    : t(
                                        lang,
                                        `${s.remainingVenues}/${s.venueCount} left`,
                                        `${s.remainingVenues}/${s.venueCount} खाली`
                                      )}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      )}

                      {!isRoom && (
                        <>
                          <div className="grid grid-cols-2 gap-3 pt-1">
                            <div className="space-y-1.5">
                              <label className="text-[11px] font-medium text-muted-foreground">
                                {t(lang, "Start time", "सुरु समय")}
                              </label>
                              <select
                                value={startMinutes ?? ""}
                                onChange={(e) => {
                                  const next = Number(e.target.value);
                                  if (!Number.isFinite(next)) return;
                                  setChosenSlot(null);
                                  setStartMinutes(next);
                                  setEndMinutes(() => {
                                    const duration = fixedPlanDuration ?? 30;
                                    return Math.min(next + duration, closingMinutes);
                                  });
                                }}
                                className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm"
                              >
                                {startMinutes == null && <option value="">--:--</option>}
                                {startOptions.map((m) => (
                                  <option key={m} value={m}>{minutesToLabel(m)}</option>
                                ))}
                              </select>
                            </div>
                            <div className="space-y-1.5">
                              <label className="text-[11px] font-medium text-muted-foreground">
                                {t(lang, "End time", "अन्त्य समय")}
                              </label>
                              {fixedPlanDuration ? (
                                <input
                                  readOnly
                                  value={minutesToLabel(
                                    Math.min((startMinutes ?? openingMinutes) + fixedPlanDuration, closingMinutes)
                                  )}
                                  className="w-full rounded-lg border border-border bg-muted/40 px-3 py-2 text-sm text-muted-foreground"
                                />
                              ) : (
                                <select
                                  value={endMinutes ?? ""}
                                  onChange={(e) => {
                                    setChosenSlot(null);
                                    setEndMinutes(Number(e.target.value));
                                  }}
                                  className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm"
                                >
                                  {endMinutes == null && <option value="">--:--</option>}
                                  {endOptions.map((m) => (
                                    <option key={m} value={m}>{minutesToLabel(m)}</option>
                                  ))}
                                </select>
                              )}
                            </div>
                          </div>
                          <p className="text-[11px] text-muted-foreground">
                            {t(
                              lang,
                              `Pick any custom time between ${minutesToLabel(openingMinutes)} and ${minutesToLabel(closingMinutes)}.`,
                              `${minutesToLabel(openingMinutes)} र ${minutesToLabel(closingMinutes)} बीच आफ्नो समय छान्नुहोस्।`
                            )}
                          </p>
                          {!planFitsHours && (
                            <p className="text-xs text-[#DC2626] bg-red-50 border border-red-100 rounded-lg px-3 py-2">
                              {fixedPlanDuration &&
                                t(
                                  lang,
                                  `This plan needs ${Math.round(fixedPlanDuration / 60)}h. Pick an earlier start time so it ends by ${minutesToLabel(closingMinutes)}.`,
                                  `यो योजनालाई ${Math.round(fixedPlanDuration / 60)} घण्टा चाहिन्छ। ${minutesToLabel(closingMinutes)} भित्र सकिन अगाडिको समय छान्नुहोस्।`
                                )}
                            </p>
                          )}
                          {planFitsHours && customRangeFull && (
                            <p className="text-xs text-[#DC2626] bg-red-50 border border-red-100 rounded-lg px-3 py-2">
                              {t(
                                lang,
                                "This time is already full for the selected slot. Please choose another available time.",
                                "छानिएको समयमा यो स्लट भरिएको छ। कृपया अर्को उपलब्ध समय छान्नुहोस्।"
                              )}
                            </p>
                          )}
                        </>
                      )}
                    </div>
                  )}

                  {serviceResources.length > 0 && (
                    <div className="space-y-1.5">
                      <label className="text-xs font-medium text-muted-foreground">
                        {t(lang, "Preferred room / specialist / table (optional)", "कोठा / विशेषज्ञ / टेबल छान्नुहोस् (वैकल्पिक)")}
                      </label>
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => setSelectedResourceId("")}
                          className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
                            !selectedResourceId
                              ? "bg-primary text-primary-foreground border-primary"
                              : "border-border text-foreground hover:bg-muted/40"
                          }`}
                        >
                          {t(lang, "Any available", "कुनै पनि उपलब्ध")}
                        </button>
                        {serviceResources.map((resItem) => {
                          const busySet = new Set(
                            chosenSlot?.busyResourceIds ?? rangeConflicts.busyResourceIds
                          );
                          const isBusy = busySet.has(resItem.id);
                          const active = selectedResourceId === resItem.id;
                          return (
                            <button
                              key={resItem.id}
                              type="button"
                              disabled={isBusy}
                              onClick={() => setSelectedResourceId(resItem.id)}
                              className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
                                isBusy
                                  ? "border-border bg-muted text-muted-foreground line-through opacity-60 cursor-not-allowed"
                                  : active
                                  ? "bg-primary text-primary-foreground border-primary"
                                  : "border-border text-foreground hover:border-primary/40"
                              }`}
                            >
                              {resItem.name}
                              <span className="ml-1 opacity-75">({resItem.capacity})</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {seatOptions.length > 0 && (
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <label className="text-xs font-medium text-muted-foreground">
                          {t(lang, "Select seats / spots", "सिट / स्थान छान्नुहोस्")}
                        </label>
                        <button
                          type="button"
                          onClick={async () => {
                            if (!selected || startMinutes == null || endMinutes == null) return;
                            const key = ensureHoldSessionKey();
                            const res = await fetch("/api/customer/bookings/hold", {
                              method: "POST",
                              headers: { "Content-Type": "application/json" },
                              body: JSON.stringify({
                                ...(publicMode ? { slug: restaurant.slug } : { token: tableToken }),
                                serviceId: selected.id,
                                sessionKey: key,
                                bookingDate: date,
                                startMinutes: isMultiDay ? selected.openingMinutes : startMinutes,
                                durationMinutes: isMultiDay ? nightsCount * 1440 : Math.max(30, endMinutes - startMinutes),
                                ...(isMultiDay ? { endDate, endMinutes: selected.openingMinutes } : {}),
                                quantity: Math.max(guests, selectedSeats.length || 1),
                                selectedResourceId: selectedResourceId || null,
                                seatNumbers: selectedSeats,
                              }),
                            });
                            const body = await res.json().catch(() => ({}));
                            if (res.ok && body.expiresAt) {
                              setHoldExpiresAt(body.expiresAt);
                              toast({ title: t(lang, "Selection held for 5 minutes", "छनोट ५ मिनेटका लागि सुरक्षित गरियो"), variant: "success" });
                            } else {
                              toast({ title: body.error || t(lang, "Could not hold selection", "सिट सुरक्षित गर्न सकिएन"), variant: "destructive" });
                            }
                          }}
                          className="text-[11px] font-medium text-primary-text hover:underline"
                        >
                          {holdExpiresAt ? t(lang, "Refresh 5m hold", "होल्ड थप्नुहोस्") : t(lang, "Hold selection (5 min)", "५ मिनेट सुरक्षित गर्नुहोस्")}
                        </button>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {seatOptions.map((seat) => {
                          const taken = new Set(chosenSlot?.takenSeats ?? rangeConflicts.takenSeats).has(seat);
                          const picked = selectedSeats.includes(seat);
                          return (
                            <button
                              key={seat}
                              type="button"
                              disabled={taken}
                              onClick={() =>
                                setSelectedSeats((prev) =>
                                  prev.includes(seat) ? prev.filter((s) => s !== seat) : [...prev, seat]
                                )
                              }
                              className={`min-w-[2.5rem] px-2.5 py-1.5 rounded-lg text-xs font-semibold border transition-colors ${
                                taken
                                  ? "border-border bg-muted text-muted-foreground line-through opacity-55 cursor-not-allowed"
                                  : picked
                                  ? "bg-primary text-primary-foreground border-primary"
                                  : "border-border bg-background text-foreground hover:border-primary/50"
                              }`}
                            >
                              {seat}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  <div className="space-y-1.5">
                    <label className="text-xs font-medium text-muted-foreground flex items-center gap-1.5"><Users className="w-3.5 h-3.5" /> {t(lang, "Guests", "जना")}</label>
                    <div className="flex items-center gap-3">
                      <button onClick={() => setGuests((g) => Math.max(minGuests, g - 1))} className="w-9 h-9 rounded-lg border border-border text-muted-foreground font-bold">−</button>
                      <span className="w-10 text-center font-bold text-foreground">{guests}</span>
                      <button onClick={() => setGuests((g) => Math.min(maxGuests, g + 1))} className="w-9 h-9 rounded-lg border border-border text-muted-foreground font-bold">+</button>
                      <span className="text-xs text-muted-foreground">{t(lang, `min ${minGuests} · max ${maxGuests}`, `न्यूनतम ${minGuests} · धेरैमा ${maxGuests}`)}</span>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="space-y-1.5">
                      <label className="text-xs font-medium text-muted-foreground">{t(lang, "Your name *", "तपाईंको नाम *")}</label>
                      <input value={name} onChange={(e) => setName(e.target.value)} className="w-full rounded-lg border border-border px-3 py-2 text-sm" placeholder={t(lang, "Name", "नाम")} />
                    </div>
                    <div className="space-y-1.5">
                      <label className="text-xs font-medium text-muted-foreground flex items-center gap-1.5"><Phone className="w-3.5 h-3.5" /> {t(lang, "Phone *", "फोन *")}</label>
                      <input value={phone} onChange={(e) => setPhone(e.target.value)} type="tel" className="w-full rounded-lg border border-border px-3 py-2 text-sm" placeholder="98xxxxxxxx" />
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-xs font-medium text-muted-foreground flex items-center gap-1.5"><StickyNote className="w-3.5 h-3.5" /> {t(lang, "Note (optional)", "टिप्पणी (वैकल्पिक)")}</label>
                    <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} className="w-full rounded-lg border border-border px-3 py-2 text-sm" />
                  </div>

                  <button
                    onClick={submitBooking}
                    disabled={submitting || (!isLongPlan && !timeSelectionValid)}
                    className="w-full bg-primary hover:bg-primary/90 disabled:opacity-50 text-primary-foreground rounded-xl py-3 font-semibold flex items-center justify-center gap-2"
                  >
                    {submitting ? <Loader2 className="w-5 h-5 animate-spin" /> : <CalendarDays className="w-5 h-5" />}
                    {t(lang, `Request booking · ${restaurant.currency} ${currentPrice.toFixed(2)}`, `बुकिङ अनुरोध · ${restaurant.currency} ${currentPrice.toFixed(2)}`)}
                  </button>
                  <p className="text-xs text-muted-foreground text-center">{t(lang, "Pay at the counter when you arrive.", "आउँदा काउन्टरमा भुक्तानी गर्नुहोस्।")}</p>
                </>
              )}
            </div>
          </>
        )}

        {/* My bookings */}
        <div className="bg-card rounded-2xl border border-border p-5">
          <h2 className="flex items-center gap-2 font-semibold text-foreground mb-3">
            <History className="w-4 h-4 text-primary-text" /> {t(lang, "My Bookings", "मेरा बुकिङहरू")}
          </h2>
          <div className="flex gap-2 mb-4">
            <input
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              type="tel"
              placeholder={t(lang, "Enter the phone you booked with", "बुक गर्दा प्रयोग गरेको फोन लेख्नुहोस्")}
              className="flex-1 rounded-lg border border-border px-3 py-2 text-sm min-w-0"
            />
            <button
              onClick={searchBookings}
              disabled={searching || !phone.trim()}
              className="px-4 py-2 rounded-lg bg-gray-900 text-white text-sm font-medium disabled:opacity-50 flex items-center gap-1.5"
            >
              {searching ? <Loader2 className="w-4 h-4 animate-spin" /> : <History className="w-4 h-4" />}
              {t(lang, "Find", "खोज्नुहोस्")}
            </button>
          </div>

          {phoneShown && (
            <div className="space-y-2">
              {myBookings.length === 0 ? (
                <p className="text-sm text-muted-foreground text-center py-4">{t(lang, "No bookings found for this phone.", "यस फोनको कुनै बुकिङ फेला परेन।")}</p>
              ) : (
                myBookings.map((b) => {
                  const Icon = typeIcon(bookingServiceType(b));
                  const statusMap: Record<string, string> = {
                    PENDING: "bg-[#FEF3C7] text-[#B45309]",
                    ACCEPTED: "bg-[#DCFCE7] text-[#15803D]",
                    REJECTED: "bg-[#FEE2E2] text-[#DC2626]",
                    COMPLETED: "bg-primary/10 text-foreground",
                    CANCELLED: "bg-muted text-muted-foreground",
                  };
                  return (
                    <div key={b.id} className="border border-border rounded-xl p-3 flex items-center gap-3">
                      <div className="w-9 h-9 rounded-lg bg-muted text-primary-text flex items-center justify-center shrink-0"><Icon className="w-4 h-4" /></div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center justify-between gap-2">
                          <p className="font-medium text-foreground text-sm truncate">{bookingServiceName(b)}</p>
                          <span className={`text-[10px] px-2 py-0.5 rounded-full font-semibold ${statusMap[b.status] ?? "bg-muted"}`}>
                            {orderStatusLabel(b.status, lang)}
                          </span>
                        </div>
                        <p className="text-xs text-muted-foreground mt-0.5">
                          {b.bookingDate} ·{" "}
                          {b.planName
                            ? b.planName
                            : `${timeLabel(b.startMinutes)}–${timeLabel(b.startMinutes + b.durationMinutes)}`}
                          {" · "}{b.guests} {t(lang, "guests", "जना")}
                          {b.amount != null && ` · ${restaurant.currency} ${Number(b.amount).toFixed(2)}`}
                        </p>
                      </div>
                    </div>
                  );
                })
              )}
              <p className="text-xs text-center text-muted-foreground pt-1">{t(lang, "We may call to confirm.", "हामी पुष्टि गर्न फोन गर्न सक्छौं।")}</p>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
