// Stands in for src/recipient/net.ts in the landing page demo (see
// vite.site.config.ts): a made-up folder, a passcode checked in the browser,
// and downloads that only say what would have downloaded.
import { toast } from "@/components/liquid-glass/glass-toast";
import { formatBytes } from "@/lib/format";
import type { TreeItem, UnlockResult } from "@/recipient/net";

export type { TreeItem, UnlockResult };
export { fileHref, zipHref } from "@/recipient/net-hrefs";

export const DEMO_PASSCODE = "SIGN-AL42-DEMO";

const TREE: TreeItem[] = [
  { type: "directory", name: "Beach day", path: "Beach day", children: [
    { type: "file", name: "IMG_0042.heic", path: "Beach day/IMG_0042.heic", size: 3_100_000 },
    { type: "file", name: "IMG_0043.heic", path: "Beach day/IMG_0043.heic", size: 2_870_000 },
    { type: "file", name: "sunset.dng", path: "Beach day/sunset.dng", size: 24_800_000 },
  ] },
  { type: "file", name: "family.mov", path: "family.mov", size: 182_000_000 },
  { type: "file", name: "itinerary.pdf", path: "itinerary.pdf", size: 860_000 },
  { type: "file", name: "notes.txt", path: "notes.txt", size: 2_400 },
];
const sizes = new Map<string, number>();
(function index(items: TreeItem[]) { for (const i of items) i.type === "file" ? sizes.set(i.path, i.size) : index(i.children); })(TREE);

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function unlock(_shareId: string, passcode: string): Promise<UnlockResult> {
  await wait(600);
  return passcode.toUpperCase() === DEMO_PASSCODE ? "ok" : "wrong";
}

export async function loadTree(): Promise<TreeItem[]> {
  await wait(300);
  return TREE;
}

function describe(href: string) {
  const url = new URL(href, location.href);
  const rest = url.pathname.split("/s/demo/")[1] ?? "";
  if (rest.startsWith("file/")) {
    const path = rest.slice(5).split("/").map(decodeURIComponent).join("/");
    return `${path.split("/").pop()} (${formatBytes(sizes.get(path) ?? 0)})`;
  }
  const picked: string[] | null = url.searchParams.get("paths") ? JSON.parse(url.searchParams.get("paths")!) : null;
  const files = [...sizes.keys()].filter((p) => !picked || picked.some((q) => p === q || p.startsWith(q + "/")));
  const total = files.reduce((sum, p) => sum + (sizes.get(p) ?? 0), 0);
  return `${files.length} file${files.length === 1 ? "" : "s"} (${formatBytes(total)}) as one zip`;
}

export function download(href: string) {
  toast("Demo download", { description: `The real link would now download ${describe(href)}.` });
}

export function downloadEach(hrefs: string[]) {
  toast("Demo download", { description: `The real link would now download ${hrefs.length} files one by one.` });
}
