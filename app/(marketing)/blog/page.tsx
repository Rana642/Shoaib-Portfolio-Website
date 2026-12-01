import type { Metadata } from "next";
import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import PageWrapper from "@/components/layout/PageWrapper";
import Reveal from "@/components/shared/Reveal";
import Tag from "@/components/ui/Tag";
import JsonLd from "@/components/shared/JsonLd";
import { getAllPosts, categories, categorySlug, estimateReadingTime } from "@/lib/posts";
import { pageMetadata } from "@/lib/seo";
import { breadcrumbSchema } from "@/lib/schema";

export const metadata: Metadata = pageMetadata({
  title: "Blog",
  description:
    "Field notes on Meta Ads, Google Ads, tracking, and funnels — what actually moves the needle in paid media, from Shoaib Nabi Noor's independent practice.",
  path: "/blog",
});

export default async function BlogPage() {
  const posts = await getAllPosts();
  const [featured, ...rest] = posts;

  return (
    <PageWrapper>
      <JsonLd
        data={breadcrumbSchema([
          { name: "Home", path: "/" },
          { name: "Blog", path: "/blog" },
        ])}
      />
      <section className="py-14 md:py-20">
        <div className="container-narrow">
          <Reveal>
            <Tag>Blog</Tag>
            <h1 className="font-serif text-hero mt-8 max-w-3xl">
              Field notes, not fluff.
            </h1>
            <p className="text-body-lg text-ink-muted mt-6 max-w-2xl">
              What I'm seeing inside real ad accounts — written for people who spend their
              own money on ads and want it back with interest.
            </p>
          </Reveal>
        </div>
      </section>

      <section className="pb-16 md:pb-24">
        <div className="container-wide">
          {/* Category filter */}
          <Reveal className="flex flex-wrap gap-3">
            <Link
              href="/blog"
              className="tag rounded-full bg-ink text-cloud px-4 py-2.5"
            >
              All
            </Link>
            {categories.map((cat) => (
              <Link
                key={cat}
                href={`/blog/category/${categorySlug(cat)}`}
                className="tag rounded-full border border-ink/15 px-4 py-2.5 hover:border-citrus hover:bg-ink/[0.03] transition-all"
              >
                {cat}
              </Link>
            ))}
          </Reveal>

          {/* Featured post */}
          {featured && (
            <Reveal delay={0.1}>
              <Link
                href={`/blog/${featured.slug}`}
                className="group grid grid-cols-1 lg:grid-cols-2 gap-8 mt-12 bg-white/50 backdrop-blur-sm border border-ink/5 rounded-xl p-8 md:p-12 transition-all duration-300 hover:shadow-[0_12px_28px_-14px_rgba(15,15,20,0.22)] hover:shadow-ink/5 hover:border-citrus/40"
              >
                <div>
                  <span className="tag text-ink-muted">
                    Featured · {featured.category}
                  </span>
                  <h2 className="font-serif text-h2 mt-6 group-hover:underline decoration-citrus decoration-2 underline-offset-8">
                    {featured.title}
                  </h2>
                </div>
                <div className="flex flex-col justify-between">
                  <p className="text-body-lg text-ink-muted">{featured.excerpt}</p>
                  <div className="flex items-center justify-between mt-8">
                    <span className="tag text-ink-muted">
                      {estimateReadingTime(featured.body)}
                    </span>
                    <ArrowUpRight
                      className="size-6 text-ink-subtle transition-all duration-300 group-hover:text-ink group-hover:translate-x-0.5 group-hover:-translate-y-0.5"
                      aria-hidden
                    />
                  </div>
                </div>
              </Link>
            </Reveal>
          )}

          {/* Rest */}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6 mt-6">
            {rest.map((post, i) => (
              <Reveal key={post.slug} delay={i * 0.08}>
                <Link
                  href={`/blog/${post.slug}`}
                  className="group flex flex-col h-full bg-white/50 backdrop-blur-sm border border-ink/5 rounded-xl p-8 transition-all duration-300 hover:shadow-[0_12px_28px_-14px_rgba(15,15,20,0.22)] hover:shadow-ink/5 hover:-translate-y-1 hover:border-citrus/40"
                >
                  <span className="tag text-ink-muted">
                    {post.category}
                  </span>
                  <h2 className="font-serif text-h3 mt-5 flex-1">{post.title}</h2>
                  <p className="text-small text-ink-muted mt-3">{post.excerpt}</p>
                  <span className="tag text-ink-muted mt-6">
                    {estimateReadingTime(post.body)}
                  </span>
                </Link>
              </Reveal>
            ))}
          </div>
        </div>
      </section>
    </PageWrapper>
  );
}
