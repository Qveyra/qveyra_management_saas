"use client";

import { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * Inline price editor for fast daily upkeep.
 *
 * - Keeps the typed draft local so typing never re-renders the whole list.
 * - Saves on blur or Enter; an explicit Save button appears only when dirty.
 * - Accepts a compact mobile layout where the input can stretch full width.
 */
export default function PriceEditor({
  label,
  value,
  currency,
  busy,
  onSave,
  className,
}: {
  label: string;
  value: string;
  currency: string;
  busy: boolean;
  onSave: (rawPrice: string) => void;
  className?: string;
}) {
  const [draft, setDraft] = useState(value);
  const focusedRef = useRef(false);

  useEffect(() => {
    if (!focusedRef.current) setDraft(value);
  }, [value]);

  const dirty = draft.trim() !== "" && draft.trim() !== value.trim();

  const commit = () => {
    if (busy) return;
    const raw = draft.trim();
    if (!raw || raw === value.trim()) {
      setDraft(value);
      return;
    }
    onSave(raw);
  };

  return (
    <div className={cn("flex items-center gap-1.5", className)}>
      <div className="relative flex-1 min-w-0">
        <span className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-[11px] text-muted-foreground">
          {currency}
        </span>
        <input
          type="text"
          inputMode="decimal"
          autoComplete="off"
          aria-label={label}
          value={draft}
          disabled={busy}
          onFocus={() => {
            focusedRef.current = true;
          }}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={() => {
            focusedRef.current = false;
            commit();
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              event.currentTarget.blur();
            } else if (event.key === "Escape") {
              setDraft(value);
              event.currentTarget.blur();
            }
          }}
          className="h-11 w-full min-w-[6.5rem] rounded-lg border border-border bg-background pl-8 pr-2 text-base text-foreground focus:outline-none focus:ring-2 focus:ring-orange-200 disabled:opacity-50 sm:h-9 sm:text-sm"
        />
      </div>
      {busy ? (
        <span className="inline-flex h-11 w-11 items-center justify-center rounded-lg border border-border shrink-0 sm:h-9 sm:w-9">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
        </span>
      ) : dirty ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={commit}
          className="h-11 px-2.5 text-xs shrink-0 sm:h-9"
        >
          Save
        </Button>
      ) : (
        <span className="h-11 w-11 shrink-0 sm:h-9 sm:w-9" aria-hidden="true" />
      )}
    </div>
  );
}
