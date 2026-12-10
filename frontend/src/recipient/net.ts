// The recipient page's only contact with the server. The landing page demo
// swaps this module for an in-browser fake (see vite.site.config.ts).
export type TreeItem =
  | { type: "file"; name: string; path: string; size: number }
  | { type: "directory"; name: string; path: string; children: TreeItem[] };

export type UnlockResult = "ok" | "wrong" | "limited";

/** Shown under the passcode field; only the demo has one. */
export const DEMO_PASSCODE: string | undefined = undefined;

export { fileHref, zipHref } from "./net-hrefs";

/** Posts the passcode like the plain form would; the server answers with the session cookie. */
export async function unlock(shareId: string, passcode: string): Promise<UnlockResult> {
  const response = await fetch(`/s/${shareId}/auth`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ passcode }),
  });
  if (response.status === 429) return "limited";
  return response.ok ? "ok" : "wrong";
}

export async function loadTree(shareId: string): Promise<TreeItem[]> {
  const response = await fetch(`/s/${shareId}/tree`);
  if (!response.ok) throw new Error("Share unavailable");
  return response.json();
}

/** Starts one download (a file or a zip). */
export function download(href: string) {
  window.location.href = href;
}

/**
 * Starts several file downloads. Browsers allow a run of anchor-click
 * downloads but may still cap them, which is why the page also offers a zip.
 */
export function downloadEach(hrefs: string[]) {
  hrefs.forEach((href, i) =>
    setTimeout(() => {
      const a = Object.assign(document.createElement("a"), { href, download: "", rel: "noopener" });
      document.body.append(a);
      a.click();
      a.remove();
    }, 80 + i * 350),
  );
}
