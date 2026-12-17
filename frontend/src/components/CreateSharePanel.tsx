import { useState } from "react";
import { motion } from "motion/react";
import { FolderOpen, FolderSearch, Send, ShieldCheck } from "lucide-react";
import { api } from "@/lib/api";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { GlassActionButton, GlassButton, GlassTabs } from "@/components/liquid-glass";
import { GlassInput } from "@/components/liquid-glass/glass-input";
import { toast } from "@/components/liquid-glass/glass-toast";

const EXPIRY_OPTIONS = [
  { value: "1", label: "1h", "aria-label": "1 hour" },
  { value: "6", label: "6h", "aria-label": "6 hours" },
  { value: "24", label: "1d", "aria-label": "1 day" },
  { value: "72", label: "3d", "aria-label": "3 days" },
  { value: "168", label: "7d", "aria-label": "7 days" },
] as const;
type Expiry = (typeof EXPIRY_OPTIONS)[number]["value"];

// The panel is a plain surface, so its glass controls use tinted glass with
// the theme's colours: clear glass over a flat panel has nothing to bend.
export function CreateSharePanel() {
  const [folder, setFolder] = useState("");
  const [hours, setHours] = useState<Expiry>("24");
  const [browsing, setBrowsing] = useState(false);

  async function browse() {
    setBrowsing(true);
    try {
      const { folderPath } = await api.selectFolder();
      if (folderPath) setFolder(folderPath);
      else toast.info("No folder selected.");
    } catch (error) {
      toast.error("Folder picker unavailable", {
        description: (error as Error).message + " - you can also paste a path.",
      });
    } finally {
      setBrowsing(false);
    }
  }

  async function create() {
    if (!folder.trim()) throw new Error("Choose a folder to transmit first.");
    const result = await api.createShare(folder.trim(), Number(hours));
    await navigator.clipboard.writeText(`${result.share.url}\nPasscode: ${result.passcode}`);
    toast.success("Secure channel open", {
      description: "Link + passcode copied. Send the passcode separately.",
    });
    setFolder("");
  }

  return (
    <motion.div
      initial={{ opacity: 0, y: 20 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay: 0.1, type: "spring", stiffness: 140, damping: 20 }}
    >
      <Card className="p-6 sm:p-7">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="font-display text-xl font-semibold">New transmission</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Point at a folder and we open a temporary, passcode-locked Cloudflare
              channel.
            </p>
          </div>
          <Badge variant="signal" className="hidden sm:flex">
            <ShieldCheck className="size-3" />
            passcode-locked
          </Badge>
        </div>

        {/* Enter in the folder field submits the form, which presses the action button. */}
        <form onSubmit={(e) => e.preventDefault()} className="mt-6 flex flex-col gap-5">
          <div className="flex flex-col gap-2">
            <span className="font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
              Folder
            </span>
            <div className="flex flex-col gap-2 sm:flex-row">
              <GlassInput
                material="tinted"
                className="w-full min-w-0 bg-background text-foreground sm:flex-1"
                inputClassName="font-mono text-sm"
                start={<FolderOpen className="size-4 opacity-60" />}
                value={folder}
                onValueChange={setFolder}
                placeholder="Paste a folder path, or browse"
                autoComplete="off"
                spellCheck={false}
                clearLabel="Clear folder"
                aria-label="Folder to share"
              />
              <GlassButton
                type="button"
                material="tinted"
                className="shrink-0 bg-secondary text-secondary-foreground"
                icon={<FolderSearch />}
                onClick={browse}
                disabled={browsing}
              >
                {browsing ? "Opening…" : "Browse"}
              </GlassButton>
            </div>
          </div>

          <div className="flex flex-col gap-2">
            <span className="font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
              Auto-close after
            </span>
            <GlassTabs
              aria-label="Auto-close after"
              options={EXPIRY_OPTIONS}
              size="sm"
              value={hours}
              onValueChange={setHours}
              className="w-fit max-w-full bg-secondary"
              highlightClassName="bg-primary text-primary-foreground"
            />
          </div>

          <div className="flex flex-col items-start justify-between gap-4 border-t border-border/70 pt-5 sm:flex-row sm:items-center">
            <p className="text-sm text-muted-foreground">
              Files never leave this device. Close the channel anytime.
            </p>
            <GlassActionButton
              type="submit"
              size="lg"
              material="tinted"
              className="w-full bg-primary text-primary-foreground sm:w-auto"
              icon={<Send className="size-4" />}
              onAction={create}
              onActionError={(error) => toast.error((error as Error).message)}
              pendingLabel="Opening channel, up to a minute…"
              successLabel="Channel open"
              resetAfter={1800}
            >
              Open secure channel
            </GlassActionButton>
          </div>
        </form>
      </Card>
    </motion.div>
  );
}
