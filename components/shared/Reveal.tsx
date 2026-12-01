import { cn } from "@/lib/utils";

/**
 * Was a fade-up on scroll. Design system v2 (2026-12-01) keeps one motion
 * moment per page, not a fade on every section, so this is now a plain
 * wrapper: content is visible at rest. `delay` is kept so callers compile.
 */
export default function Reveal({
  className,
  id,
  children,
}: {
  delay?: number;
  className?: string;
  id?: string;
  children: React.ReactNode;
}) {
  return (
    <div id={id} className={cn(className)}>
      {children}
    </div>
  );
}
