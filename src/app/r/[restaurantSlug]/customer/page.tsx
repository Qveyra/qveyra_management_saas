import { redirect } from "next/navigation";

/** Customer QR opens the same business catalogue in browse mode. */
export default async function CustomerCataloguePage({ params }: { params: Promise<{ restaurantSlug: string }> }) {
  const { restaurantSlug } = await params;
  redirect(`/r/${encodeURIComponent(restaurantSlug)}?view=1`);
}
