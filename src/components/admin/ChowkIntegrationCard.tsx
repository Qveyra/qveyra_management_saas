"use client";

import { useEffect, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { Check, Copy, KeyRound, Loader2, RefreshCw, Trash2 } from "lucide-react";

interface Props {
  slug: string;
}

export default function ChowkIntegrationCard({ slug }: Props) {
  const { toast } = useToast();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [configured, setConfigured] = useState(false);
  const [apiKeyPrefix, setApiKeyPrefix] = useState<string | null>(null);
  const [freshKey, setFreshKey] = useState<string | null>(null);
  const [copied, setCopied] = useState<"slug" | "key" | null>(null);

  useEffect(() => {
    let active = true;
    fetch("/api/admin/integration/api-key")
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!active || !data) return;
        setConfigured(Boolean(data.configured));
        setApiKeyPrefix(data.apiKeyPrefix ?? null);
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  async function handleGenerate() {
    setBusy(true);
    try {
      const res = await fetch("/api/admin/integration/api-key", { method: "POST" });
      if (!res.ok) {
        toast({ title: "Failed to generate API key", variant: "destructive" });
        return;
      }
      const data = await res.json();
      setConfigured(true);
      setApiKeyPrefix(data.apiKeyPrefix ?? null);
      setFreshKey(data.apiKey ?? null);
      toast({ title: "API key generated", description: "Copy it now — it won't be shown again." });
    } finally {
      setBusy(false);
    }
  }

  async function handleRevoke() {
    setBusy(true);
    try {
      const res = await fetch("/api/admin/integration/api-key", { method: "DELETE" });
      if (!res.ok) {
        toast({ title: "Failed to revoke API key", variant: "destructive" });
        return;
      }
      setConfigured(false);
      setApiKeyPrefix(null);
      setFreshKey(null);
      toast({ title: "API key revoked" });
    } finally {
      setBusy(false);
    }
  }

  async function copyValue(kind: "slug" | "key", value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(kind);
      setTimeout(() => setCopied((prev) => (prev === kind ? null : prev)), 1500);
    } catch {
      toast({ title: "Copy failed", variant: "destructive" });
    }
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center justify-between gap-2">
          <CardTitle className="text-base flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-primary" />
            Chowk Storefront API Integration
          </CardTitle>
          <span
            className={`text-xs font-medium px-2.5 py-0.5 rounded-full ${
              configured
                ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                : "bg-muted text-muted-foreground"
            }`}
          >
            {loading ? "Checking..." : configured ? `Active (${apiKeyPrefix ?? "key"}...)` : "Not configured"}
          </span>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">
          Connect this business to Chowk so your live menu, products, and services appear automatically on your Chowk storefront.
        </p>

        <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-muted/40 px-3 py-2 text-sm">
          <span className="text-muted-foreground">Business Slug:</span>
          <code className="font-mono font-medium text-foreground">{slug}</code>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => copyValue("slug", slug)}
            className="ml-auto h-7 px-2 text-xs"
          >
            {copied === "slug" ? <Check className="w-3.5 h-3.5 mr-1" /> : <Copy className="w-3.5 h-3.5 mr-1" />}
            {copied === "slug" ? "Copied" : "Copy"}
          </Button>
        </div>

        {freshKey ? (
          <div className="space-y-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
            <p className="font-medium text-foreground">New API Key (copy now — shown once):</p>
            <div className="flex items-center gap-2">
              <code className="flex-1 break-all font-mono text-xs bg-background/80 rounded px-2 py-1.5 border">
                {freshKey}
              </code>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => copyValue("key", freshKey)}
              >
                {copied === "key" ? <Check className="w-3.5 h-3.5 mr-1" /> : <Copy className="w-3.5 h-3.5 mr-1" />}
                {copied === "key" ? "Copied" : "Copy"}
              </Button>
            </div>
          </div>
        ) : null}

        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            onClick={handleGenerate}
            disabled={busy || loading}
            className="bg-primary text-primary-foreground hover:bg-primary/90"
          >
            {busy ? (
              <Loader2 className="w-4 h-4 animate-spin mr-1.5" />
            ) : (
              <RefreshCw className="w-4 h-4 mr-1.5" />
            )}
            {configured ? "Rotate API Key" : "Generate API Key"}
          </Button>
          {configured ? (
            <Button type="button" variant="outline" onClick={handleRevoke} disabled={busy || loading}>
              <Trash2 className="w-4 h-4 mr-1.5" />
              Revoke Key
            </Button>
          ) : null}
        </div>
      </CardContent>
    </Card>
  );
}
