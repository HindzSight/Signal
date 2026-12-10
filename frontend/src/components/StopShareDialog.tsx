import { AlertTriangle } from "lucide-react";
import type { Share } from "@/lib/types";
import { api } from "@/lib/api";
import {
  GlassDialog,
  GlassDialogClose,
  GlassDialogContent,
  GlassDialogDescription,
  GlassDialogFooter,
  GlassDialogIcon,
  GlassDialogTitle,
} from "@/components/liquid-glass/glass-dialog";
import { toast } from "@/components/liquid-glass/glass-toast";

// An alert: the sender has to answer it. They chose to stop this share, so
// the confirming answer is the solid one (the kit keeps `destructive` for
// answers the user didn't set out to take), recoloured from the kit's blue to
// the theme's red. The `!` is needed: the kit's own colour rule outranks a
// plain bg-* class.
export function StopShareDialog({
  share,
  onOpenChange,
}: {
  share: Share | null;
  onOpenChange: (open: boolean) => void;
}) {
  async function confirm() {
    if (!share) return;
    try {
      await api.stopShare(share.id);
      toast.success("Channel closed", {
        description: "The public link is dead. Downloads were cut off.",
      });
    } catch (error) {
      toast.error((error as Error).message);
    }
  }

  return (
    <GlassDialog alert open={!!share} onOpenChange={onOpenChange}>
      <GlassDialogContent>
        <GlassDialogIcon className="text-destructive">
          <AlertTriangle className="size-5" />
        </GlassDialogIcon>
        <GlassDialogTitle>Close this channel?</GlassDialogTitle>
        <GlassDialogDescription>
          The link for <span className="font-mono">{share?.name}</span> stops working
          immediately and any active downloads are interrupted. This can't be undone.
        </GlassDialogDescription>
        <GlassDialogFooter>
          <GlassDialogClose className="focus-visible:outline-ring!">Keep sharing</GlassDialogClose>
          <GlassDialogClose
            variant="solid"
            className="bg-destructive! text-destructive-foreground! focus-visible:outline-ring!"
            onClick={confirm}
          >
            Close channel
          </GlassDialogClose>
        </GlassDialogFooter>
      </GlassDialogContent>
    </GlassDialog>
  );
}
