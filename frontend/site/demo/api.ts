// Stands in for src/lib/api.ts in the landing page demo (see vite.site.config.ts).
import type { Credentials, CreateShareResult, Share } from "@/lib/types";
import * as store from "./store";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export const api = {
  health: async () => ({ cloudflared: true }),
  selectFolder: async () => { await wait(350); return { folderPath: store.nextFolder() as string | null }; },
  listShares: async (): Promise<Share[]> => [],
  createShare: (folderPath: string, expiresInHours: number): Promise<CreateShareResult> => store.createShare(folderPath, expiresInHours),
  stopShare: async (id: string) => { await wait(200); return { stopped: store.stopShare(id) }; },
  credentials: async (id: string): Promise<Credentials> => store.credentials(id),
};
