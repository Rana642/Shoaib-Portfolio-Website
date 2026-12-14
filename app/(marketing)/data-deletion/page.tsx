/*
 * Linked from the Meta apps' "User data deletion" setting (Socially Snap Planner, ABS Marketing).
 * NOT legal advice; keep it in line with /privacy.
 */
import type { Metadata } from "next";
import PageWrapper from "@/components/layout/PageWrapper";
import Reveal from "@/components/shared/Reveal";
import Tag from "@/components/ui/Tag";
import { pageMetadata } from "@/lib/seo";

export const metadata: Metadata = pageMetadata({
  title: "Data Deletion",
  description: "How to remove Ads by Shoaib's access to your Facebook, Instagram or ad accounts, and how to have your data deleted.",
  path: "/data-deletion",
});

const sections = [
  {
    title: "What this covers",
    body: [
      "When a client connects a Facebook Page, an Instagram account or an ad account so I can manage it, the connection goes through my Meta apps (Socially Snap Planner and ABS Marketing). This page explains how to remove that access and how to have the related data deleted.",
    ],
  },
  {
    title: "Remove access yourself",
    body: [
      "Facebook: open Settings & privacy → Settings → Business integrations, find the app and choose Remove.",
      "Instagram: open Settings → Website permissions → Apps and websites, and remove the app.",
      "Business portfolio: in Meta Business Settings, open Partners or Integrations and remove Ads by Shoaib or the app.",
      "Once access is removed, I can no longer read or post to that account.",
    ],
  },
  {
    title: "Ask me to delete your data",
    body: [
      "Email hello@adsbyshoaib.com from the address you work with me on, and say which Page, Instagram account or ad account it is about. I may ask you to confirm the request.",
      "I delete the data within 30 days and reply when it's done.",
    ],
  },
  {
    title: "What gets deleted",
    body: [
      "The stored access to your accounts (kept encrypted), the list of connected Pages and accounts, and the planned posts, drafts and captions for your project, if you ask for those too.",
      "Post statistics aren't kept: they are read when needed and not stored.",
    ],
  },
  {
    title: "What may stay",
    body: [
      "Posts already published stay on your Page or account until you remove them there. Meta keeps its own records under its own policies.",
      "Anything the law requires me to keep, such as invoices, for as long as it requires.",
    ],
  },
];

export default function DataDeletionPage() {
  return (
    <PageWrapper>
      <section className="py-14 md:py-20">
        <div className="container-narrow">
          <Reveal>
            <Tag>Legal</Tag>
            <h1 className="font-serif italic text-hero mt-8">
              Data Deletion<span className="text-citrus">.</span>
            </h1>
            <p className="text-small text-ink-subtle mt-4">Last updated: December 2026</p>
          </Reveal>

          <div className="mt-14 max-w-2xl space-y-12">
            {sections.map((section) => (
              <Reveal key={section.title}>
                <h2 className="font-serif italic text-h3 mb-4">{section.title}</h2>
                <div className="space-y-3">
                  {section.body.map((para, i) => (
                    <p key={i} className="text-body text-ink-muted">
                      {para}
                    </p>
                  ))}
                </div>
              </Reveal>
            ))}
          </div>
        </div>
      </section>
    </PageWrapper>
  );
}
