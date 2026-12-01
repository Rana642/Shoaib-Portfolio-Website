import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { cn } from "@/lib/utils";

type ButtonProps = {
  variant?: "primary" | "secondary" | "ghost";
  href?: string;
  withArrow?: boolean;
  /** Renders a plain <a download> instead of next/link — for static file downloads. */
  download?: boolean;
  /** Renders a plain <a target="_blank"> for off-site links (e.g. affiliate). */
  external?: boolean;
  /** rel for external links — defaults to a sponsored affiliate rel. */
  rel?: string;
  className?: string;
  children: React.ReactNode;
} & React.ButtonHTMLAttributes<HTMLButtonElement>;

// Design system v2 (2026-12-01): 6px radius, 44px+ tall, semibold 15px.
const base =
  "group inline-flex items-center justify-center gap-2 rounded-[6px] min-h-11 px-6 py-3 text-[15px] font-semibold transition-all duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-cobalt/45";

const variants = {
  // The one citrus element on a screen: citrus fill, ink text (12:1)
  primary: "bg-citrus text-ink hover:-translate-y-px hover:shadow-[0_12px_28px_-14px_rgba(15,15,20,0.35)]",
  // The alternative: ink outline
  secondary: "bg-transparent text-ink border-[1.5px] border-ink hover:bg-ink hover:text-cloud",
  ghost:
    "min-h-0 px-0 py-0 rounded-none text-ink underline underline-offset-[5px] decoration-cobalt decoration-2",
};

export default function Button({
  variant = "primary",
  href,
  withArrow = false,
  download = false,
  external = false,
  rel = "sponsored noopener noreferrer",
  className,
  children,
  ...props
}: ButtonProps) {
  const classes = cn(base, variants[variant], className);
  const content = (
    <>
      {children}
      {/* v2 buttons carry no arrow on the primary (the label says what happens) */}
      {withArrow && variant !== "primary" && (
        <ArrowRight
          className="size-4 transition-transform duration-300 group-hover:translate-x-1"
          aria-hidden
        />
      )}
    </>
  );

  if (href && external) {
    return (
      <a href={href} target="_blank" rel={rel} className={classes}>
        {content}
      </a>
    );
  }

  if (href && download) {
    return (
      <a href={href} download className={classes}>
        {content}
      </a>
    );
  }

  if (href) {
    return (
      <Link href={href} className={classes}>
        {content}
      </Link>
    );
  }
  return (
    <button className={classes} {...props}>
      {content}
    </button>
  );
}
