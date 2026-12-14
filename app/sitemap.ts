// Static: built once per deploy (also required by the Cloudflare static export).
export const dynamic = "force-static";

import type { MetadataRoute } from "next";
import { siteUrl } from "@/lib/seo";
import { getServices } from "@/lib/services";
import { getAllCaseStudies } from "@/lib/case-studies";
import { getAllPosts, categories, categorySlug } from "@/lib/posts";
import { solutions } from "@/lib/solutions";
import { setups } from "@/lib/setups";

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const staticPaths = [
    "",
    "/services",
    "/hotel-marketing",
    "/google-business-profile-management",
    "/solutions",
    ...solutions.map((s) => `/solutions/${s.slug}`),
    "/setups",
    ...setups.map((s) => `/setups/${s.slug}`),
    "/about",
    "/case-studies",
    "/blog",
    "/shoaib-nabi-noor",
    "/hostinger-coupon",
    "/contact",
    "/privacy",
    "/terms",
    "/data-deletion",
  ];
  const staticEntries = staticPaths.map((path) => ({
    url: `${siteUrl}${path}`,
    lastModified: new Date(),
  }));

  const services = await getServices();
  const serviceEntries = services.map((s) => ({
    url: `${siteUrl}/services/${s.slug}`,
    lastModified: new Date(),
  }));

  const caseStudies = await getAllCaseStudies();
  const caseStudyEntries = caseStudies.map((cs) => ({
    url: `${siteUrl}/case-studies/${cs.slug}`,
    lastModified: new Date(cs.publishedAt),
  }));

  const posts = await getAllPosts();
  const postEntries = posts.map((p) => ({
    url: `${siteUrl}/blog/${p.slug}`,
    lastModified: new Date(p.publishedAt),
  }));

  const categoryEntries = categories.map((c) => ({
    url: `${siteUrl}/blog/category/${categorySlug(c)}`,
    lastModified: new Date(),
  }));

  return [...staticEntries, ...serviceEntries, ...caseStudyEntries, ...postEntries, ...categoryEntries];
}
