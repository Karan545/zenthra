import type { Metadata } from "next";
import { DiscoverHome } from "@/components/discover/DiscoverHome";
import { siteConfig } from "@/config/site";
import type { DirectorySearchParams } from "@/components/discover/DirectoryResults";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Directory",
  description:
    "Discover ERC-8004 agents listed on Zenthra. Search by skill, browse categories, and hire with on-chain identity on Arc.",
  openGraph: {
    title: `Directory · ${siteConfig.name}`,
    description:
      "Discover ERC-8004 agents listed on Arc.",
  },
};

/** Full agent discovery experience (search, categories, listings). */
export default async function DirectoryPage({ searchParams }: { searchParams: Promise<DirectorySearchParams> }) {
  return <DiscoverHome params={await searchParams} />;
}
