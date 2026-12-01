import type { Metadata } from "next";
import PageWrapper from "@/components/layout/PageWrapper";
import {
  HeroV2,
  TrustStripV2,
  LeaksV2,
  ResultsV2,
  ServicesV2,
  ProcessV2,
  AboutV2,
  FaqV2,
  FinalCtaV2,
} from "@/components/home/HomeV2";
import JsonLd from "@/components/shared/JsonLd";
import { pageMetadata } from "@/lib/seo";
import { faqPageSchema } from "@/lib/schema";
import { getFaqs } from "@/lib/faq";
import { getServices } from "@/lib/services";
import { getAllCaseStudies } from "@/lib/case-studies";

export const metadata: Metadata = pageMetadata({
  title: "Performance Marketing Consultant for Meta & Google Ads | Shoaib Nabi Noor",
  description:
    "I fix ad accounts that spend but don't sell. Meta and Google Ads, tracking, and funnels, managed by one accountable consultant. Get a free audit.",
  path: "/",
  titleAbsolute: true,
});

export default async function Home() {
  const [faqs, services, caseStudies] = await Promise.all([getFaqs(), getServices(), getAllCaseStudies()]);

  return (
    <PageWrapper>
      <JsonLd data={faqPageSchema(faqs.map((f) => ({ question: f.q, answer: f.a })))} />
      <HeroV2 />
      <TrustStripV2 />
      <LeaksV2 />
      <ResultsV2 caseStudies={caseStudies.slice(0, 3)} />
      <ServicesV2 services={services} />
      <ProcessV2 />
      <AboutV2 />
      <FaqV2 faqs={faqs} />
      <FinalCtaV2 />
    </PageWrapper>
  );
}
