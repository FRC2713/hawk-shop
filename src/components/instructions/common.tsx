import { AlertTriangle, CheckCircle2, Loader2 } from "lucide-react";
import { Badge } from "~/components/ui/badge";
import {
  INSTRUCTION_STATUS_LABELS,
  type InstructionStatus,
} from "~/lib/instructions/shared";

/** Status in words with an icon, never color alone. */
export function StatusBadge({ status }: { status: InstructionStatus }) {
  if (status === "ready")
    return (
      <Badge variant="outline" className="gap-1">
        <CheckCircle2
          className="size-3 text-[var(--hawk-teal)]"
          aria-hidden="true"
        />
        {INSTRUCTION_STATUS_LABELS.ready}
      </Badge>
    );
  if (status === "failed")
    return (
      <Badge variant="destructive" className="gap-1">
        <AlertTriangle className="size-3" aria-hidden="true" />
        {INSTRUCTION_STATUS_LABELS.failed}
      </Badge>
    );
  return (
    <Badge variant="secondary" className="gap-1">
      <Loader2 className="size-3 animate-spin" aria-hidden="true" />
      {INSTRUCTION_STATUS_LABELS[status]}
    </Badge>
  );
}

/** Shown wherever Claude would write, when the server has no API key. */
export function WriterMissingNotice() {
  return (
    <p className="bg-muted border-l-4 border-[var(--hawk-teal)] px-3.5 py-3 text-sm">
      Claude isn't set up on this server, so steps list their parts and joints
      without written instructions. Ask the operator to set{" "}
      <code>ANTHROPIC_API_KEY</code>.
    </p>
  );
}

export function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}
