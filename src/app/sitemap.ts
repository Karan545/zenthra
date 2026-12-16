import type { MetadataRoute } from "next";
import { siteConfig } from "@/config/site";
import { CATEGORIES } from "@/data/categories";
import { readDirectoryListedIds } from "@/lib/directoryServer";

export const revalidate = 300;

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const pages = ["/", "/directory", "/categories", "/register", "/jobs", "/docs", "/faq", "/contact", "/terms", "/privacy"];
  const agentIds = await readDirectoryListedIds().catch(() => []);

  const paths = [
    ...pages,
    ...CATEGORIES.map(({ slug }) => `/category/${slug}`),
    ...agentIds.map((id) => `/agent/${id}`),
  ];
  return paths.map((path) => ({ url: new URL(path, siteConfig.url).toString() }));
}
