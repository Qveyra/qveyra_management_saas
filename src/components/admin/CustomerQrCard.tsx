"use client";

import * as React from "react";
import { QRCodeSVG } from "qrcode.react";
import Link from "next/link";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { t } from "@/lib/i18n";
import { Copy, Download, Printer, QrCode, Smartphone, Users, CheckCircle2, XCircle } from "lucide-react";

interface Props {
  slug: string;
  name: string;
  language?: string;
  orderingEnabled?: boolean;
  bookingEnabled?: boolean;
  showRegisterLink?: boolean;
}

function roundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function drawCenteredText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  font: string,
  color: string,
  maxWidth?: number
) {
  ctx.fillStyle = color;
  ctx.font = font;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  if (maxWidth) ctx.fillText(text, x, y, maxWidth);
  else ctx.fillText(text, x, y);
}

/**
 * One permanent registered-customer QR for every business, independent of
 * table QRs. It points to /r/[slug]/customer where customers verify their
 * registered mobile number by OTP and then use the features their plan enables
 * (remote ordering, remote bookings, catalogue browsing).
 */
export default function CustomerQrCard({
  slug,
  name,
  language = "EN",
  orderingEnabled = true,
  bookingEnabled = false,
  showRegisterLink = false,
}: Props) {
  const { toast } = useToast();
  const origin = React.useSyncExternalStore(
    () => () => {},
    () => window.location.origin,
    () => ""
  );
  const [downloading, setDownloading] = React.useState(false);
  const publicUrl = origin ? `${origin}/r/${slug}/customer` : "";
  const displayUrl = `/r/${slug}/customer`;
  const catalogueUrl = `/r/${slug}`;

  const copyLink = async (url: string, label = t(language, "Link copied", "लिंक कपी भयो")) => {
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      toast({ title: label, variant: "success" });
    } catch {
      toast({ title: t(language, "Could not copy link", "लिंक कपी गर्न सकिएन"), variant: "destructive" });
    }
  };

  const downloadQr = async () => {
    if (!publicUrl) return;
    setDownloading(true);
    try {
      const { toDataURL } = await import("qrcode");
      const qrDataUrl = await toDataURL(publicUrl, {
        margin: 2,
        width: 720,
        errorCorrectionLevel: "M",
        color: { dark: "#000000", light: "#ffffff" },
      });
      const W = 1000;
      const H = 1280;
      const canvas = document.createElement("canvas");
      canvas.width = W;
      canvas.height = H;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Canvas unavailable");

      const bg = ctx.createLinearGradient(0, 0, W, H);
      bg.addColorStop(0, "#0b0f19");
      bg.addColorStop(0.5, "#101726");
      bg.addColorStop(1, "#0b0f19");
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, W, H);

      const glow = ctx.createRadialGradient(W / 2, H / 2, 0, W / 2, H / 2, 460);
      glow.addColorStop(0, "rgba(255, 107, 53, 0.18)");
      glow.addColorStop(1, "rgba(255, 107, 53, 0)");
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, W, H);

      ctx.fillStyle = "#F97316";
      ctx.fillRect(0, 0, W, 12);

      drawCenteredText(ctx, name, W / 2, 130, "800 56px Inter, sans-serif", "#ffffff", 840);
      drawCenteredText(
        ctx,
        t(language, "REGISTERED CUSTOMER QR", "दर्ता ग्राहक QR कोड"),
        W / 2,
        205,
        "600 26px Inter, sans-serif",
        "#c6cbd8",
        800
      );

      const cardX = 100;
      const cardY = 270;
      const cardW = W - 200;
      const cardH = 720;
      ctx.shadowColor = "rgba(0, 0, 0, 0.55)";
      ctx.shadowBlur = 60;
      ctx.shadowOffsetY = 12;
      ctx.fillStyle = "#ffffff";
      roundedRectPath(ctx, cardX, cardY, cardW, cardH, 36);
      ctx.fill();
      ctx.shadowColor = "transparent";
      ctx.shadowBlur = 0;
      ctx.shadowOffsetY = 0;

      const qrImg = new Image();
      qrImg.src = qrDataUrl;
      await new Promise((resolve, reject) => {
        qrImg.onload = resolve;
        qrImg.onerror = reject;
      });
      const qrSize = 560;
      ctx.drawImage(qrImg, cardX + (cardW - qrSize) / 2, cardY + 80, qrSize, qrSize);

      drawCenteredText(
        ctx,
        t(language, "Scan to verify · order & book", "स्क्यान गरी प्रमाणित गर्नुहोस् · अर्डर र बुकिङ"),
        W / 2,
        cardY + cardH - 52,
        "700 28px Inter, sans-serif",
        "#0b0f19",
        760
      );

      drawCenteredText(
        ctx,
        t(
          language,
          "Verify your registered mobile number to place orders and bookings.",
          "अर्डर र बुकिङका लागि दर्ता गरिएको मोबाइल नम्बर प्रमाणित गर्नुहोस्।"
        ),
        W / 2,
        H - 180,
        "500 26px Inter, sans-serif",
        "#c6cbd8",
        780
      );
      ctx.fillStyle = "rgba(255, 255, 255, 0.12)";
      ctx.fillRect(250, H - 120, W - 500, 1);
      drawCenteredText(ctx, "Powered by Qveyra", W / 2, H - 68, "600 22px Inter, sans-serif", "#6c7488");

      const link = document.createElement("a");
      link.href = canvas.toDataURL("image/png");
      link.download = `${slug}-registered-customer-qr.png`;
      link.click();
      toast({ title: t(language, "QR downloaded", "QR डाउनलोड भयो"), variant: "success" });
    } catch {
      toast({ title: t(language, "Could not generate QR", "QR बनाउन सकिएन"), variant: "destructive" });
    } finally {
      setDownloading(false);
    }
  };

  const features = [
    { label: t(language, "Order online", "अनलाइन अर्डर"), enabled: orderingEnabled },
    { label: t(language, "Book services", "सेवा बुकिङ"), enabled: bookingEnabled },
  ];

  return (
    <Card id="customer-qr-card">
      <CardHeader>
        <CardTitle className="text-base flex items-center gap-2">
          <QrCode className="w-4 h-4 text-primary-text" />
          {t(language, "Registered Customer QR Code", "दर्ता ग्राहक QR कोड")}
        </CardTitle>
      </CardHeader>
      <CardContent>
        <div className="flex flex-col sm:flex-row items-start gap-5">
          <div className="w-40 h-40 rounded-xl border border-border bg-white flex items-center justify-center shrink-0 p-2">
            {publicUrl ? (
              <QRCodeSVG value={publicUrl} size={144} level="M" includeMargin />
            ) : (
              <span className="text-xs text-muted-foreground">{t(language, "Loading QR…", "QR लोड हुँदै…")}</span>
            )}
          </div>
          <div className="space-y-2 flex-1 min-w-0">
            <p className="flex items-center gap-1.5 text-sm font-medium text-foreground">
              <Smartphone className="w-4 h-4 text-primary-text shrink-0" />
              {t(
                language,
                "One permanent QR for registered customers — separate from table QRs",
                "दर्ता ग्राहकहरूका लागि एउटा स्थायी QR — टेबल QR भन्दा छुट्टै"
              )}
            </p>
            <p className="text-xs text-muted-foreground">
              {t(
                language,
                "Customers verify their mobile number once by OTP. Names can repeat, but each mobile number is unique per business. Orders show the customer's name and number instead of a table number.",
                "ग्राहकले एकपटक मोबाइल नम्बर OTP मार्फत प्रमाणित गर्छन्। नाम उस्तै हुन सक्छ तर मोबाइल नम्बर व्यवसायका लागि अद्वितीय हुन्छ। अर्डरमा टेबल नम्बरको सट्टा ग्राहकको नाम र नम्बर देखिन्छ।"
              )}
            </p>
            <div className="flex flex-wrap gap-1.5 pt-0.5">
              {features.map((feature) => (
                <span
                  key={feature.label}
                  className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${
                    feature.enabled
                      ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                      : "border-border bg-muted/50 text-muted-foreground"
                  }`}
                >
                  {feature.enabled ? <CheckCircle2 className="w-3 h-3" /> : <XCircle className="w-3 h-3" />}
                  {feature.label}
                </span>
              ))}
              <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 text-emerald-700 px-2 py-0.5 text-[11px] font-medium">
                <CheckCircle2 className="w-3 h-3" />
                {t(language, "Catalogue", "क्याटलग")}
              </span>
            </div>
            <p className="text-xs text-muted-foreground">
              {t(language, "Link", "लिंक")}:{" "}
              <code className="bg-muted px-1.5 py-0.5 rounded text-foreground break-all">{displayUrl}</code>
            </p>
            {showRegisterLink && (
              <Link
                href="/admin/customers"
                className="inline-flex items-center gap-1.5 text-xs font-medium text-primary-text hover:underline"
              >
                <Users className="w-3.5 h-3.5" />
                {t(language, "Register customers", "ग्राहक दर्ता गर्नुहोस्")}
              </Link>
            )}
            <div className="flex flex-wrap gap-2 pt-1">
              <Button
                type="button"
                onClick={downloadQr}
                disabled={!publicUrl || downloading}
                className="bg-primary text-primary-foreground hover:bg-primary/90"
                size="sm"
              >
                <Download className="w-4 h-4 mr-1.5" />
                {downloading
                  ? t(language, "Generating…", "बनाउँदै…")
                  : t(language, "Download QR", "QR डाउनलोड गर्नुहोस्")}
              </Button>
              <Button type="button" variant="outline" onClick={() => window.print()} disabled={!publicUrl} size="sm">
                <Printer className="w-4 h-4 mr-1.5" />
                {t(language, "Print QR", "QR प्रिन्ट")}
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => void copyLink(publicUrl)}
                disabled={!publicUrl}
                size="sm"
              >
                <Copy className="w-4 h-4 mr-1.5" />
                {t(language, "Copy link", "लिंक कपी")}
              </Button>
            </div>
            <p className="text-[11px] text-muted-foreground pt-1">
              {t(language, "Public view-only catalogue:", "सार्वजनिक केवल-हेर्ने क्याटलग:")}{" "}
              <button
                type="button"
                onClick={() => void copyLink(origin ? `${origin}${catalogueUrl}` : catalogueUrl, t(language, "Catalogue link copied", "क्याटलग लिंक कपी भयो"))}
                disabled={!origin}
                className="underline underline-offset-2 hover:text-foreground disabled:opacity-60"
              >
                {catalogueUrl}
              </button>
            </p>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
