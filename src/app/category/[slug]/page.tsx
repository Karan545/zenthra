import type { Metadata } from "next";
import { CategoryPageContent } from "@/components/discover/CategoryPageContent";
import { getCategoryBySlug } from "@/data/categories";
import type { DirectorySearchParams } from "@/components/discover/DirectoryResults";

export const dynamic = "force-dynamic";

interface CategoryPageProps {
  params: Promise<{ slug: string }>;
  searchParams: Promise<DirectorySearchParams>;
}

export async function generateMetadata({
  params,
}: CategoryPageProps): Promise<Metadata> {
  const { slug } = await params;
  const cat = getCategoryBySlug(slug);
  return {
    title: cat ? cat.name : "Category",
    description: cat?.description ?? "Browse agents in this category.",
  };
}

export default async function CategoryPage({ params, searchParams }: CategoryPageProps) {
  const [{ slug }, query] = await Promise.all([params, searchParams]);
  return <CategoryPageContent slug={slug} params={query} />;
}
