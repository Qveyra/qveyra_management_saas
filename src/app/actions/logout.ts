"use server";

import { signOut } from "@/lib/auth";

/** Relative redirect avoids constructing a callback from a forwarded host. */
export async function logoutAction() {
  await signOut({ redirectTo: "/login" });
}
