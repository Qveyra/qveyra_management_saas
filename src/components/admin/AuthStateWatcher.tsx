"use client";

import { useEffect } from "react";

export default function AuthStateWatcher() {
  useEffect(() => {
    const onPageShow = (e: PageTransitionEvent) => {
      // Revalidate restored admin documents at the server. A signed-out page
      // restored from bfcache must not remain visible as an authenticated view.
      if (e.persisted) {
        window.location.reload();
      }
    };
    window.addEventListener("pageshow", onPageShow);
    return () => window.removeEventListener("pageshow", onPageShow);
  }, []);

  return null;
}
