import type { Share, Transfer } from "@/lib/types";

/**
 * An in-browser stand-in for the Signal server, for the landing page demo.
 * Nothing leaves the browser: shares, links and downloads are all simulated.
 */
type Listener = (shares: Share[]) => void;

const HOUR = 3_600_000;
const listeners = new Set<Listener>();
let shares: Share[] = [];
const passcodes = new Map<string, string>();

const FOLDERS = ["~/Pictures/Holiday Photos", "~/Documents/Tax 2026", "~/Movies/Wedding Edit", "~/Music/Demos"];
const FILES = [
  ["beach.jpg", 4_200_000], ["sunset.dng", 24_800_000], ["family.mov", 182_000_000], ["notes.txt", 2_400],
  ["itinerary.pdf", 860_000], ["Holiday Photos.zip", 96_000_000], ["IMG_0042.heic", 3_100_000],
] as const;
const WORDS = ["quiet", "harbor", "beacon", "amber", "signal", "drift", "lantern", "coast", "ember", "tide"];

const pick = <T,>(list: readonly T[]) => list[Math.floor(Math.random() * list.length)];
const id = () => Math.random().toString(36).slice(2, 12);
const passcode = () => Array.from({ length: 3 }, () => Math.random().toString(36).slice(2, 6).toUpperCase()).join("-");
const fakeUrl = (shareId: string) => `https://${pick(WORDS)}-${pick(WORDS)}-${pick(WORDS)}.trycloudflare.com/s/${shareId}`;

function emit() {
  const snapshot = shares.map((s) => ({ ...s, transfers: s.transfers.map((t) => ({ ...t })) }));
  listeners.forEach((l) => l(snapshot));
}

export function subscribe(listener: Listener) {
  listeners.add(listener);
  listener(shares);
  return () => void listeners.delete(listener);
}

function startTransfer(share: Share, file?: readonly [string, number]) {
  const [name, size] = file ?? pick(FILES);
  const transfer: Transfer = { id: id(), file: name, size, bytesSent: 0, percent: 0, speed: 0, status: "active", startedAt: Date.now() };
  share.transfers.push(transfer);
  // Keep the card short: drop the oldest finished downloads.
  while (share.transfers.length > 3) {
    const done = share.transfers.findIndex((t) => t.status !== "active");
    if (done < 0) break;
    share.transfers.splice(done, 1);
  }
  emit();
}

// One clock moves every active download and, now and then, starts a new one.
setInterval(() => {
  let changed = false;
  for (const share of shares) {
    if (share.status !== "active") continue;
    for (const t of share.transfers) {
      if (t.status !== "active") continue;
      const speed = Math.max(400_000, Math.min(t.size / 6, 9_000_000)) * (0.7 + Math.random() * 0.6);
      t.bytesSent = Math.min(t.size, t.bytesSent + speed * 0.4);
      t.speed = Math.round(speed);
      t.percent = Math.round((t.bytesSent / t.size) * 100);
      if (t.bytesSent >= t.size) { t.status = Math.random() < 0.9 ? "completed" : "cancelled"; t.speed = 0; }
      changed = true;
    }
    if (!share.transfers.some((t) => t.status === "active") && Math.random() < 0.12) startTransfer(share);
  }
  if (changed) emit();
}, 400);

export function createShare(folderPath: string, expiresInHours: number) {
  const share: Share = {
    id: id(),
    name: folderPath.split(/[\\/]/).filter(Boolean).pop() || folderPath,
    url: null,
    expiresAt: Date.now() + expiresInHours * HOUR,
    status: "starting",
    transfers: [],
  };
  const code = passcode();
  passcodes.set(share.id, code);
  shares = [share, ...shares];
  emit();
  return new Promise<{ share: Share; passcode: string }>((resolve) =>
    setTimeout(() => {
      share.url = fakeUrl(share.id);
      share.status = "active";
      emit();
      resolve({ share: { ...share }, passcode: code });
      // The "recipient" shows up a moment later.
      setTimeout(() => share.status === "active" && startTransfer(share), 2500);
    }, 1400),
  );
}

export function stopShare(shareId: string) {
  const before = shares.length;
  shares = shares.filter((s) => s.id !== shareId);
  emit();
  return shares.length < before;
}

export function credentials(shareId: string) {
  const share = shares.find((s) => s.id === shareId);
  if (!share) throw new Error("Share not found");
  return { url: share.url, passcode: passcodes.get(shareId)! };
}

export const nextFolder = (() => { let i = 0; return () => FOLDERS[i++ % FOLDERS.length]; })();

// Start with one share mid-download, so the demo looks alive on arrival.
void createShare("~/Pictures/Holiday Photos", 24).then(({ share }) => {
  const live = shares.find((s) => s.id === share.id);
  if (live) { startTransfer(live, ["family.mov", 182_000_000]); startTransfer(live, ["notes.txt", 2_400]); }
});
