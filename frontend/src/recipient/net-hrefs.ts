// The share's download URLs, shared by the real page and the landing page demo.
export const fileHref = (shareId: string, path: string) =>
  `/s/${shareId}/file/${path.split("/").map(encodeURIComponent).join("/")}`;
export const zipHref = (shareId: string, paths?: string[]) =>
  `/s/${shareId}/zip${paths ? `?paths=${encodeURIComponent(JSON.stringify(paths))}` : ""}`;
