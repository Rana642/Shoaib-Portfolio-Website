import { cn } from "@/lib/utils";

type TagProps = {
  /** "pill" = neutral badge (hairline, faint fill); "plain" = eyebrow label with the citrus bar */
  variant?: "pill" | "plain";
  className?: string;
  children: React.ReactNode;
};

// Design system v2: sentence case, semibold, no tracking. Citrus never carries text on Cloud.
export default function Tag({ variant = "pill", className, children }: TagProps) {
  return (
    <span
      className={cn(
        "tag",
        variant === "pill" &&
          "inline-flex items-center gap-2 rounded-full border border-ink/10 bg-ink/[0.03] px-3 py-1.5 text-[13px] text-ink",
        variant === "plain" && "text-ink-muted",
        className
      )}
    >
      {children}
    </span>
  );
}
