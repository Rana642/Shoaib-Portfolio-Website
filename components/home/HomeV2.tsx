/*
 * Homepage v2 ("Scoreboard", design A, approved 2026-12-01).
 * Built on the v2 design system: Bricolage Grotesque headings, Instrument Sans
 * body, one citrus action per view, flat cards with ink/10 hairlines.
 * Copy is the approved site copy, unchanged.
 */
import Image from "next/image";
import Link from "next/link";
import Button from "@/components/ui/Button";
import type { Service } from "@/lib/services";
import type { CaseStudyMeta } from "@/lib/case-studies";
import type { Faq } from "@/lib/faq";

const WRAP = "mx-auto w-full max-w-[1200px] px-4 sm:px-6";
const H2 = "font-serif font-bold text-[clamp(2rem,4vw,3rem)] leading-[1.05] tracking-[-0.03em] text-balance";

function SectionTag({ children, dark = false }: { children: React.ReactNode; dark?: boolean }) {
  return (
    <span className={`flex items-center gap-2.5 text-sm font-semibold ${dark ? "text-cloud/75" : "text-ink-muted"}`}>
      <span aria-hidden className="h-[3px] w-6 rounded-sm bg-citrus" />
      {children}
    </span>
  );
}

const linkUnderline =
  "font-semibold underline decoration-cobalt decoration-2 underline-offset-[5px] hover:decoration-[3px]";

/* ── Hero ─────────────────────────────────────────────── */
const BARS = [
  { h: "22%", c: "bg-cloud/20" },
  { h: "30%", c: "bg-cloud/20" },
  { h: "26%", c: "bg-cloud/20" },
  { h: "44%", c: "bg-cobalt" },
  { h: "58%", c: "bg-cobalt" },
  { h: "74%", c: "bg-forest" },
  { h: "100%", c: "bg-citrus" },
];

export function HeroV2() {
  return (
    <section className={`${WRAP} grid items-center gap-14 pb-24 pt-14 md:pt-20 lg:grid-cols-[1.15fr_1fr]`}>
      <div className="flex min-w-0 flex-col gap-7">
        <SectionTag>Performance marketing consultant · Meta &amp; Google Ads</SectionTag>
        <h1 className="font-serif text-[clamp(2.75rem,6vw,5rem)] font-extrabold leading-[0.98] tracking-[-0.04em] text-balance">
          Performance marketing that brings customers, not just clicks.
        </h1>
        <p className="max-w-[34rem] text-[1.1875rem] leading-relaxed text-ink-muted">
          I find where your ad spend leaks, fix it, and scale what works across{" "}
          <strong className="font-semibold text-ink">Meta, Google, YouTube, and TikTok</strong>.
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <Button href="/contact" className="px-7 text-base">Get a free audit</Button>
          <Button href="/case-studies" variant="secondary" className="text-base">See the results</Button>
        </div>
        <p className="text-sm text-ink-muted">30-minute call. No pitch. You leave with a fix list.</p>
      </div>

      <div className="relative mx-auto w-full max-w-[520px] lg:mx-0">
        <div className="relative aspect-[4/5] overflow-hidden rounded-[20px] bg-ink/5">
          <Image
            src="/images/portraits/shoaib-black-office.webp"
            alt="Shoaib Nabi Noor, performance marketing consultant"
            fill
            priority
            sizes="(min-width: 1024px) 520px, 100vw"
            className="object-cover object-[center_20%]"
          />
        </div>
        {/* The scoreboard: the one moment on the page */}
        <div className="absolute -bottom-8 left-4 right-4 flex flex-col gap-3.5 rounded-xl bg-ink p-5 text-cloud shadow-[0_24px_48px_-20px_rgba(15,15,20,0.5)] sm:left-[-2rem] sm:right-auto sm:w-[300px]">
          <div className="flex items-center gap-2 text-[13px] font-semibold text-cloud/75">
            <span aria-hidden className="size-2 rounded-full bg-forest" />
            Shoaib Nabi Noor · Multan
          </div>
          <div className="flex gap-6">
            <div>
              <div className="font-serif text-[2.375rem] font-bold leading-none tracking-[-0.02em] text-citrus tabular-nums">$2.5M+</div>
              <div className="mt-1.5 text-[13px] text-cloud/75">Ad spend managed</div>
            </div>
            <div>
              <div className="font-serif text-[2.375rem] font-bold leading-none tracking-[-0.02em] tabular-nums">6+ yrs</div>
              <div className="mt-1.5 text-[13px] text-cloud/75">In paid media</div>
            </div>
          </div>
          <div aria-hidden className="flex h-11 items-end gap-1.5 border-t border-cloud/10 pt-3">
            {BARS.map((b, i) => (
              <span key={i} className={`flex-1 rounded-[3px] ${b.c} origin-bottom motion-safe:animate-[bar-rise_.6s_ease-out_both]`} style={{ height: b.h, animationDelay: `${i * 70}ms` }} />
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}

/* ── Credentials strip ────────────────────────────────── */
export function TrustStripV2() {
  const icon = "size-5 shrink-0 stroke-ink";
  return (
    <section className="border-y border-ink/10">
      <div className={`${WRAP} flex flex-wrap items-center gap-x-12 gap-y-4 py-5 text-[15px] font-medium`}>
        <span className="text-sm text-ink-muted">Credentials</span>
        <span className="flex items-center gap-2.5">
          <svg aria-hidden viewBox="0 0 24 24" fill="none" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className={icon}><circle cx="12" cy="9" r="6" /><path d="M8.5 14 7 22l5-3 5 3-1.5-8" /></svg>
          Meta Ads — Certified Media Buyer
        </span>
        <span className="flex items-center gap-2.5">
          <svg aria-hidden viewBox="0 0 24 24" fill="none" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className={icon}><path d="M3 12l6 6L21 6" /></svg>
          Google Ads — Hands-On Media Buyer
        </span>
        <span className="flex items-center gap-2.5">
          <svg aria-hidden viewBox="0 0 24 24" fill="none" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className={icon}><path d="M4 20V10M10 20V4M16 20v-7M22 20H2" /></svg>
          GA4 &amp; Tag Manager
        </span>
      </div>
    </section>
  );
}

/* ── Pain points as a leaking funnel ─────────────────── */
const LEAKS = [
  { text: "Ads run. Leads don't come.", href: "/solutions/facebook-ads-not-working", w: "w-full" },
  { text: "Leads come. None of them buy.", href: "/solutions/low-quality-leads", w: "w-full sm:w-[90%]" },
  { text: "You can't tell which ad actually works.", href: "/solutions/conversion-tracking-not-working", w: "w-full sm:w-[80%]" },
  { text: "Bookings go to OTAs, and you pay commission on every one.", href: "/hotel-marketing", w: "w-full sm:w-[70%]" },
];

export function LeaksV2() {
  return (
    <section className="bg-ink text-cloud">
      <div className={`${WRAP} grid gap-16 py-24 md:py-28 lg:grid-cols-[0.9fr_1.1fr]`}>
        <div className="flex min-w-0 flex-col gap-5">
          <SectionTag dark>Sound familiar?</SectionTag>
          <h2 className="font-serif text-[clamp(2.25rem,4.4vw,3.5rem)] font-bold leading-[1.02] tracking-[-0.03em] text-balance">
            Spending on ads but not seeing sales?
          </h2>
          <p className="mt-2 max-w-[26rem] font-serif text-[1.375rem] font-semibold leading-snug text-citrus">
            If one of these is you, you don&apos;t need more ads. You need the leak found.
          </p>
          <a href="#process" className={`${linkUnderline} mt-2 self-start text-cloud`}>How I fix this</a>
        </div>
        <ol className="flex min-w-0 flex-col items-center gap-2.5">
          {LEAKS.map((l, i) => (
            <li key={l.text} className={l.w}>
              <Link
                href={l.href}
                className="flex items-center gap-4 rounded-xl border border-cloud/10 bg-cloud/[0.06] px-6 py-5 transition-colors hover:border-citrus/60"
              >
                <span className="min-w-[3.25rem] font-serif text-[15px] font-bold text-citrus">Leak {i + 1}</span>
                <span className="text-lg font-medium">{l.text}</span>
              </Link>
            </li>
          ))}
          <li aria-hidden className="mt-1.5 flex gap-3.5">
            <span className="h-3.5 w-2 rounded bg-citrus" />
            <span className="h-5 w-2 rounded bg-citrus/70" />
            <span className="h-3.5 w-2 rounded bg-citrus/45" />
          </li>
        </ol>
      </div>
    </section>
  );
}

/* ── Case studies ─────────────────────────────────────── */
export function ResultsV2({ caseStudies }: { caseStudies: CaseStudyMeta[] }) {
  return (
    <section className={`${WRAP} flex flex-col gap-12 py-24 md:py-28`}>
      <div className="flex flex-wrap items-end justify-between gap-6">
        <div className="flex max-w-2xl flex-col gap-3.5">
          <SectionTag>Proof</SectionTag>
          <h2 className={H2}>Results I&apos;d put my name on.</h2>
        </div>
        <Link href="/case-studies" className={linkUnderline}>All case studies</Link>
      </div>
      <div className="grid gap-6 md:grid-cols-3">
        {caseStudies.map((cs) => (
          <Link
            key={cs.slug}
            href={`/case-studies/${cs.slug}`}
            className="flex flex-col gap-3.5 rounded-xl border border-ink/10 bg-ink/[0.03] p-7 transition-shadow hover:shadow-[0_12px_28px_-14px_rgba(15,15,20,0.22)]"
          >
            <span className="text-[13px] font-semibold text-ink-muted">{cs.industry} · {cs.client}</span>
            <h3 className="self-start border-b-4 border-citrus pb-3.5 font-serif text-[1.625rem] font-bold leading-[1.15] tracking-[-0.02em]">
              {cs.outcome}
            </h3>
            <p className="text-[15px] text-ink-muted">{cs.title}</p>
          </Link>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-4">
        <span className="font-serif text-[1.375rem] font-semibold">Want this for your business?</span>
        <Button href="/contact">Get a free audit</Button>
      </div>
    </section>
  );
}

/* ── Services ─────────────────────────────────────────── */
const SWATCH: Record<string, string> = {
  "meta-ads": "bg-cobalt",
  "google-ads": "bg-citrus",
  "tracking-analytics": "bg-forest",
};

export function ServicesV2({ services }: { services: Service[] }) {
  return (
    <section id="services" className="border-y border-ink/10 bg-ink/[0.03]">
      <div className={`${WRAP} flex flex-col gap-12 py-24 md:py-28`}>
        <div className="flex flex-col gap-3.5">
          <SectionTag>How I fix it</SectionTag>
          <h2 className={H2}>One consultant. The full funnel.</h2>
          <p className="max-w-xl text-[1.1875rem] text-ink-muted">
            I don&apos;t just run ads. I fix the whole path from first click to paying customer.
          </p>
        </div>
        <div className="grid gap-px overflow-hidden rounded-xl border border-ink/10 bg-ink/10 md:grid-cols-2">
          {services.slice(0, 4).map((s) => (
            <Link key={s.slug} href={`/services/${s.slug}`} className="flex flex-col gap-3 bg-cloud p-8 transition-colors hover:bg-cloud/60 md:p-9">
              <span className="flex items-center gap-2.5 text-[15px] font-semibold">
                <span aria-hidden className={`size-2.5 rounded-[3px] ${SWATCH[s.slug] ?? "bg-ink"}`} />
                {s.title}
              </span>
              <span className="font-serif text-[1.75rem] font-bold leading-[1.1] tracking-[-0.02em]">{s.tagline}</span>
              <span className="text-base text-ink-muted">{s.summary}</span>
            </Link>
          ))}
        </div>
      </div>
    </section>
  );
}

/* ── Process ──────────────────────────────────────────── */
const STEPS = [
  { title: "Free audit", description: "I review your ads, tracking, and funnel.", h: "h-1/3" },
  { title: "Fix list", description: "You get the top 3 leaks, in plain words.", h: "h-2/3" },
  { title: "Launch and scale", description: "We fix, test, and grow what works.", h: "h-full" },
];

export function ProcessV2() {
  return (
    <section id="process" className={`${WRAP} flex flex-col gap-14 py-24 md:py-28`}>
      <h2 className={H2}>Three steps to your first fix.</h2>
      <ol className="grid gap-8 md:grid-cols-3">
        {STEPS.map((s, i) => (
          <li key={s.title} className="flex flex-col gap-4">
            <div aria-hidden className="flex h-12 items-end gap-1">
              <span className={`w-3.5 rounded-[3px] bg-citrus ${s.h}`} />
              {i < STEPS.length - 1 && <span className="h-px flex-1 self-center bg-ink/10" />}
            </div>
            <span className="font-serif text-[15px] font-bold text-ink-muted">Step {i + 1}</span>
            <h3 className="font-serif text-[1.625rem] font-bold tracking-[-0.02em]">{s.title}</h3>
            <p className="text-ink-muted">{s.description}</p>
          </li>
        ))}
      </ol>
      <Button href="/contact" className="self-start">Get a free audit</Button>
    </section>
  );
}

/* ── About ────────────────────────────────────────────── */
export function AboutV2() {
  return (
    <section className={`${WRAP} pb-24 md:pb-28`}>
      <div className="flex flex-wrap items-center gap-14 border-t border-ink/10 pt-24 md:pt-28">
        <div className="relative aspect-square w-full max-w-[380px] overflow-hidden rounded-[20px]">
          <Image
            src="/images/portraits/shoaib-navy-light.webp"
            alt="Shoaib Nabi Noor"
            fill
            sizes="380px"
            className="object-cover object-[center_18%]"
          />
        </div>
        <div className="flex min-w-0 flex-[1_1_420px] flex-col gap-5">
          <h2 className="font-serif text-[2.5rem] font-bold leading-[1.05] tracking-[-0.03em]">Shoaib Nabi Noor</h2>
          <p className="max-w-[38rem] text-[1.1875rem] leading-relaxed">
            I&apos;m a performance marketing specialist with 6+ years inside ad accounts for brands in 8 industries.
            Every account gets the same rule: numbers first, opinions second.
          </p>
          <p className="font-serif text-[1.375rem] font-semibold leading-snug">
            I don&apos;t sell services. I sell outcomes I&apos;d stake my name on.
          </p>
          <Button href="/about" variant="secondary" className="self-start">More about me</Button>
        </div>
      </div>
    </section>
  );
}

/* ── FAQ ──────────────────────────────────────────────── */
export function FaqV2({ faqs }: { faqs: Faq[] }) {
  return (
    <section className="border-t border-ink/10 bg-ink/[0.03]">
      <div className={`${WRAP} grid gap-14 py-24 md:py-28 lg:grid-cols-[1fr_2fr]`}>
        <div className="flex flex-col gap-3.5">
          <SectionTag>Questions</SectionTag>
          <h2 className={H2}>Asked before, answered honestly.</h2>
        </div>
        <div className="flex min-w-0 flex-col">
          {faqs.map((f, i) => (
            <details key={f.q} open={i === 0} className="group border-t border-ink/10 py-5 last:border-b">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-6 text-lg font-semibold [&::-webkit-details-marker]:hidden">
                {f.q}
                <span aria-hidden className="relative size-4 shrink-0">
                  <span className="absolute inset-x-0 top-1/2 h-0.5 -translate-y-1/2 bg-ink" />
                  <span className="absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 bg-ink transition-transform group-open:scale-y-0" />
                </span>
              </summary>
              <p className="mt-3 max-w-[40rem] text-ink-muted">{f.a}</p>
            </details>
          ))}
        </div>
      </div>
    </section>
  );
}

/* ── Final CTA ────────────────────────────────────────── */
export function FinalCtaV2() {
  return (
    <section className={`${WRAP} py-24`}>
      <div className="relative flex flex-col items-center gap-4 overflow-hidden rounded-[20px] bg-ink px-6 py-20 text-center text-cloud">
        <div aria-hidden className="absolute bottom-0 right-10 hidden h-36 items-end gap-2 md:flex">
          <span className="h-1/4 w-3.5 rounded-t-[3px] bg-cobalt" />
          <span className="h-[45%] w-3.5 rounded-t-[3px] bg-forest" />
          <span className="h-[70%] w-3.5 rounded-t-[3px] bg-citrus" />
          <span className="h-full w-3.5 rounded-t-[3px] bg-citrus" />
        </div>
        <span className="text-sm font-semibold text-cloud/75">Your move</span>
        <h2 className="font-serif text-[clamp(2.5rem,5.5vw,4.5rem)] font-extrabold leading-none tracking-[-0.04em]">
          Let&apos;s find your leak.
        </h2>
        <p className="max-w-[32rem] text-[1.1875rem] text-cloud/75">
          One call. I&apos;ll show you what I&apos;d fix first, whether we work together or not.
        </p>
        <div className="mt-3 flex flex-wrap justify-center gap-3">
          <Button href="/contact" className="px-8 text-base">Get a free audit</Button>
          <Button
            href="https://wa.me/923017461642"
            external
            rel="noopener noreferrer"
            variant="secondary"
            className="border-cloud/40 text-base text-cloud hover:bg-cloud hover:text-ink"
          >
            Message on WhatsApp
          </Button>
        </div>
      </div>
    </section>
  );
}
