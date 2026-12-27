import { auth } from "@/lib/auth";
import { NextResponse } from "next/server";
import { mkdir, writeFile } from "fs/promises";
import path from "path";
import { randomUUID } from "crypto";
import sharp from "sharp";
import { enforceAdminApiFeature } from "@/lib/admin-api-guard";

export const runtime = "nodejs";

const MAX_BYTES = 5 * 1024 * 1024; // 5MB upload limit before processing
const ALLOWED = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);
const MAX_DIMENSION = 1600;
const WEBP_QUALITY = 82;

export async function POST(req: Request) {
  const session = await auth();
  const restaurantId = (session?.user as { restaurantId?: string | null })?.restaurantId;
  if (!restaurantId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const featureDenied = await enforceAdminApiFeature(restaurantId, "/api/admin/upload");
  if (featureDenied) return featureDenied;

  const form = await req.formData();
  const file = form.get("file");
  if (!(file instanceof File)) {
    return NextResponse.json({ error: "No file uploaded" }, { status: 400 });
  }
  if (file.size <= 0) return NextResponse.json({ error: "File is empty" }, { status: 400 });
  if (file.size > MAX_BYTES) {
    return NextResponse.json({ error: "Image is too large (max 5MB)", code: "FILE_TOO_LARGE" }, { status: 400 });
  }
  if (!ALLOWED.has(file.type)) {
    return NextResponse.json({ error: "Only JPG, PNG, WEBP or GIF images are allowed" }, { status: 400 });
  }

  const bytes = Buffer.from(await file.arrayBuffer());
  // Basic signature check to avoid disguised files.
  const isJpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  const isPng = bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  const isGif = bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46;
  const isWebp = bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP";
  const okSig = (file.type === "image/jpeg" && isJpeg) || (file.type === "image/png" && isPng) || (file.type === "image/gif" && isGif) || (file.type === "image/webp" && isWebp);
  if (!okSig) return NextResponse.json({ error: "Invalid image file" }, { status: 400 });

  let output: Buffer;
  let ext = "webp";
  try {
    if (file.type === "image/gif") {
      // Preserve GIFs (may be animated); only resize if extremely large.
      const image = sharp(bytes, { animated: true });
      const meta = await image.metadata();
      const needsResize = (meta.width ?? 0) > MAX_DIMENSION || (meta.height ?? 0) > MAX_DIMENSION;
      output = needsResize
        ? await image.resize({ width: MAX_DIMENSION, height: MAX_DIMENSION, fit: "inside", withoutEnlargement: true }).gif().toBuffer()
        : bytes;
      ext = "gif";
    } else {
      output = await sharp(bytes)
        .rotate()
        .resize({ width: MAX_DIMENSION, height: MAX_DIMENSION, fit: "inside", withoutEnlargement: true })
        .webp({ quality: WEBP_QUALITY })
        .toBuffer();
    }
  } catch {
    return NextResponse.json({ error: "Could not process image. Try a different file." }, { status: 400 });
  }

  const dir = path.join(process.cwd(), "public", "uploads", "menu");
  await mkdir(dir, { recursive: true });

  const filename = `${restaurantId}-${Date.now()}-${randomUUID().slice(0, 8)}.${ext}`;
  await writeFile(path.join(dir, filename), output);

  return NextResponse.json({ url: `/uploads/menu/${filename}` });
}
