"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { Layers } from "lucide-react";
import { clientRequest } from "@/lib/client-request";

export function PracticeLink() {
  const [due, setDue] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    async function refresh() {
      if (document.hidden) return;
      try {
        const response = await clientRequest("/api/learning?summary=1", {signal: controller.signal});
        if (response.ok) setDue((await response.json()).due);
      } catch { /* The workspace remains reachable if the private count is unavailable. */ }
    }
    void refresh();
    document.addEventListener("visibilitychange", refresh);
    return () => { controller.abort(); document.removeEventListener("visibilitychange", refresh); };
  }, []);
  return <Link prefetch={false} href="/practice" className="text-button"><Layers size={15} />Practice{due > 0 ? ` · ${due} due` : ""}</Link>;
}
