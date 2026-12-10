import { useEffect, useMemo, useState } from "react";
import { ArrowDown, ChevronRight, Download, Folder, FileText, KeyRound, Lock } from "lucide-react";
import { BeaconMark } from "@/components/BeaconMark";
import { Backdrop } from "@/components/Backdrop";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { GlassActionButton, GlassButton } from "@/components/liquid-glass";
import { GlassInput } from "@/components/liquid-glass/glass-input";
import { GlassToaster } from "@/components/liquid-glass/glass-toast";
import { Checkbox } from "@/components/liquid-glass/controls/Checkbox";
import { formatBytes } from "@/lib/format";
import * as net from "@/recipient/net";
import type { TreeItem } from "@/recipient/net";

export type ShareState = { id: string; name: string; authenticated: boolean; error?: string };

// The kit's checkbox takes a literal colour, not a CSS variable: the theme's --signal.
const SIGNAL = "#ff7a29";

/**
 * The page a recipient opens through the tunnel: a passcode gate, then the
 * shared folder. Panels are plain; the controls are Liquid Glass.
 */
export function RecipientApp({ share }: { share: ShareState }) {
  const [authed, setAuthed] = useState(share.authenticated);
  return (
    <div className="relative min-h-screen">
      <Backdrop />
      <main className="relative z-[2] mx-auto grid min-h-screen max-w-3xl place-items-center px-4 py-10 sm:px-6">
        {authed ? <FolderBrowser share={share} /> : <PasscodeGate share={share} onUnlocked={() => setAuthed(true)} />}
      </main>
      <GlassToaster />
    </div>
  );
}

function Eyebrow() {
  return <p className="font-mono text-[11px] font-semibold uppercase tracking-[0.24em] text-primary">Signal · Secure transfer</p>;
}

function PasscodeGate({ share, onUnlocked }: { share: ShareState; onUnlocked: () => void }) {
  const [passcode, setPasscode] = useState("");
  const [error, setError] = useState(share.error ?? "");

  async function submit() {
    setError("");
    const result = await net.unlock(share.id, passcode.trim());
    if (result === "ok") return onUnlocked();
    throw new Error(result === "limited" ? "Too many attempts. Try again in a few minutes." : "Incorrect passcode. Please try again.");
  }

  return (
    <Card className="w-full max-w-md p-7 sm:p-9">
      <BeaconMark className="size-12" />
      <div className="mt-5">
        <Eyebrow />
        <h1 className="mt-1.5 text-3xl font-bold">{share.name}</h1>
        <p className="mt-3 text-sm text-muted-foreground">
          This folder is protected. Enter the passcode the sender shared with you to view and download files.
        </p>
      </div>
      {/* Enter in the field submits the form, which presses the action button. */}
      <form onSubmit={(e) => e.preventDefault()} className="mt-7 flex flex-col gap-3">
        <label className="font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground" htmlFor="passcode">
          Passcode
        </label>
        <GlassInput
          id="passcode"
          material="tinted"
          size="lg"
          className="w-full bg-background text-foreground"
          inputClassName="font-mono tracking-[0.08em]"
          start={<KeyRound className="size-4 opacity-60" />}
          value={passcode}
          onValueChange={setPasscode}
          placeholder="XXXX-XXXX-XXXX"
          autoComplete="off"
          spellCheck={false}
          autoFocus
          clearLabel="Clear passcode"
        />
        {error && <p className="text-sm font-medium text-destructive">{error}</p>}
        <GlassActionButton
          type="submit"
          size="lg"
          material="tinted"
          className="mt-2 w-full bg-primary text-primary-foreground"
          icon={<Lock className="size-4" />}
          onAction={submit}
          onActionError={(e) => setError((e as Error).message)}
          pendingLabel="Checking…"
          successLabel="Unlocked"
        >
          Open secure folder
        </GlassActionButton>
      </form>
      {net.DEMO_PASSCODE && (
        <p className="mt-5 text-center text-xs text-muted-foreground">
          Demo passcode:{" "}
          <button type="button" className="font-mono text-primary underline underline-offset-4" onClick={() => setPasscode(net.DEMO_PASSCODE!)}>
            {net.DEMO_PASSCODE}
          </button>
        </p>
      )}
      <p className="mt-6 text-center text-xs text-muted-foreground">The sender can stop this share at any time.</p>
    </Card>
  );
}

const filesUnder = (item: TreeItem): string[] => (item.type === "file" ? [item.path] : item.children.flatMap(filesUnder));

function FolderBrowser({ share }: { share: ShareState }) {
  const [tree, setTree] = useState<TreeItem[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());

  useEffect(() => {
    net.loadTree(share.id).then(setTree, () => setFailed(true));
  }, [share.id]);

  const allFiles = useMemo(() => (tree ? tree.flatMap(filesUnder) : []), [tree]);

  function toggle(paths: string[], on: boolean) {
    setSelected((prev) => {
      const next = new Set(prev);
      paths.forEach((p) => (on ? next.add(p) : next.delete(p)));
      return next;
    });
  }

  if (failed) {
    return (
      <Card className="w-full max-w-md p-8 text-center">
        <h1 className="text-2xl font-bold">Share unavailable</h1>
        <p className="mt-2 text-sm text-muted-foreground">This share may have expired or been stopped by its sender.</p>
      </Card>
    );
  }

  const picked = [...selected];
  return (
    <Card className="w-full overflow-hidden">
      <header className="flex flex-col items-start justify-between gap-4 border-b border-border p-6 sm:flex-row sm:p-7">
        <div className="min-w-0">
          <Eyebrow />
          <h1 className="mt-1.5 truncate text-3xl font-bold">{share.name}</h1>
          <p className="mt-2 text-sm text-muted-foreground">Download single files, a selection, or the whole folder.</p>
        </div>
        <Badge variant="online" className="shrink-0">
          <span className="inline-block size-2 rounded-full bg-online" />
          access granted
        </Badge>
      </header>

      {tree && tree.length > 0 && (
        <div className="flex flex-col gap-3 border-b border-border px-4 py-4 sm:px-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <GlassButton
              material="tinted"
              className="bg-primary text-primary-foreground"
              icon={<ArrowDown />}
              onClick={() => net.download(net.zipHref(share.id))}
            >
              Download all (.zip)
            </GlassButton>
            <GlassButton
              material="tinted"
              className="bg-secondary text-secondary-foreground"
              onClick={() => { setSelecting(!selecting); setSelected(new Set()); }}
            >
              {selecting ? "Cancel" : "Select files"}
            </GlassButton>
          </div>
          {selecting && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="mr-auto font-mono text-xs text-muted-foreground">
                {picked.length} of {allFiles.length} selected
              </span>
              <GlassButton
                size="sm"
                material="tinted"
                className="bg-secondary text-secondary-foreground"
                onClick={() => setSelected(picked.length === allFiles.length ? new Set() : new Set(allFiles))}
              >
                {picked.length === allFiles.length ? "Select none" : "Select all"}
              </GlassButton>
              <GlassButton
                size="sm"
                material="tinted"
                className="bg-secondary text-secondary-foreground"
                disabled={!picked.length}
                onClick={() => net.downloadEach(picked.map((p) => net.fileHref(share.id, p)))}
              >
                Download each
              </GlassButton>
              <GlassButton
                size="sm"
                material="tinted"
                className="bg-primary text-primary-foreground"
                icon={<ArrowDown />}
                disabled={!picked.length}
                onClick={() => net.download(net.zipHref(share.id, picked))}
              >
                Download selected (.zip)
              </GlassButton>
            </div>
          )}
        </div>
      )}

      <div className="max-h-[62vh] overflow-auto p-3 sm:p-4">
        {tree === null ? (
          <p className="p-8 text-center text-sm text-muted-foreground">Loading folder…</p>
        ) : tree.length === 0 ? (
          <p className="p-8 text-center text-sm text-muted-foreground">This folder is empty.</p>
        ) : (
          <Tree items={tree} shareId={share.id} selecting={selecting} selected={selected} onToggle={toggle} />
        )}
      </div>
    </Card>
  );
}

type RowProps = { shareId: string; selecting: boolean; selected: Set<string>; onToggle: (paths: string[], on: boolean) => void };
type TreeProps = RowProps & { items: TreeItem[] };

// ponytail: one glass checkbox per row; fine for typical folders, virtualise the list if shares with thousands of files appear.
function Tree({ items, ...props }: TreeProps) {
  return (
    <ul className="flex flex-col">
      {items.map((item) => (item.type === "directory" ? <FolderRow key={item.path} item={item} {...props} /> : <FileRow key={item.path} item={item} {...props} />))}
    </ul>
  );
}

function RowCheck({ paths, selected, onToggle, label }: { paths: string[]; selected: Set<string>; onToggle: RowProps["onToggle"]; label: string }) {
  const checked = paths.length > 0 && paths.every((p) => selected.has(p));
  return (
    // The kit's checkbox is named by its <label>; keep that label for screen readers only.
    <span className="shrink-0 [&_label]:sr-only">
      <Checkbox theme="dark" size="sm" color={SIGNAL} label={label} checked={checked} onChange={(on) => onToggle(paths, on)} />
    </span>
  );
}

function FileRow({ item, shareId, selecting, selected, onToggle }: RowProps & { item: Extract<TreeItem, { type: "file" }> }) {
  const href = net.fileHref(shareId, item.path);
  return (
    <li className="group flex items-center gap-3 rounded-xl px-2 py-2 transition-colors hover:bg-secondary/60 sm:px-3">
      {selecting && <RowCheck paths={[item.path]} selected={selected} onToggle={onToggle} label={`Select ${item.name}`} />}
      <FileText className="size-4 shrink-0 text-muted-foreground" />
      <a
        href={href}
        onClick={(e) => { e.preventDefault(); net.download(href); }}
        className="min-w-0 flex-1 truncate text-sm hover:text-signal-glow"
      >
        {item.name}
      </a>
      <span className="shrink-0 font-mono text-xs text-muted-foreground tabular-nums">{formatBytes(item.size)}</span>
      <a
        href={href}
        onClick={(e) => { e.preventDefault(); net.download(href); }}
        aria-label={`Download ${item.name}`}
        className="grid size-8 shrink-0 place-items-center rounded-full text-primary opacity-60 transition hover:bg-primary/15 hover:opacity-100"
      >
        <Download className="size-4" />
      </a>
    </li>
  );
}

function FolderRow({ item, ...props }: RowProps & { item: Extract<TreeItem, { type: "directory" }> }) {
  const [open, setOpen] = useState(true);
  const { shareId, selecting, selected, onToggle } = props;
  return (
    <li>
      <div className="flex items-center gap-3 rounded-xl px-2 py-2 transition-colors hover:bg-secondary/60 sm:px-3">
        {selecting && <RowCheck paths={filesUnder(item)} selected={selected} onToggle={onToggle} label={`Select everything in ${item.name}`} />}
        <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="flex min-w-0 flex-1 items-center gap-2 text-left">
          <ChevronRight className={`size-4 shrink-0 text-muted-foreground transition-transform ${open ? "rotate-90" : ""}`} />
          <Folder className="size-4 shrink-0 text-primary" />
          <span className="truncate text-sm font-semibold">{item.name}</span>
        </button>
        <button
          type="button"
          onClick={() => net.download(net.zipHref(shareId, [item.path]))}
          aria-label={`Download folder ${item.name} as .zip`}
          className="grid size-8 shrink-0 place-items-center rounded-full text-primary opacity-60 transition hover:bg-primary/15 hover:opacity-100"
        >
          <Download className="size-4" />
        </button>
      </div>
      {open && (
        <div className="ml-5 border-l border-border pl-2">
          <Tree items={item.children} {...props} />
        </div>
      )}
    </li>
  );
}
