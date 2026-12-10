// Stands in for src/hooks/useShares.ts in the landing page demo (see vite.site.config.ts).
import { useEffect, useState } from "react";
import type { Share } from "@/lib/types";
import { subscribe } from "./store";

export function useShares() {
  const [shares, setShares] = useState<Share[]>([]);
  useEffect(() => subscribe(setShares), []);
  return { shares, connection: "live" as const };
}
