import { notFound } from "next/navigation";
import { PageHeader } from "@/components/layout/PageHeader";
import { Button } from "@/components/ui/Button";
import { getCategoryBySlug } from "@/data/categories";
import { DirectoryResults, type DirectorySearchParams } from "@/components/discover/DirectoryResults";
import { readDirectoryAgents } from "@/lib/directoryServer";

export async function CategoryPageContent({ slug, params }: { slug: string; params: DirectorySearchParams }) {
  const category = getCategoryBySlug(slug);
  if (!category) notFound();
  const { agents, incomplete } = await readDirectoryAgents().catch(() => ({ agents: [], incomplete: true }));
  return (
    <>
      <PageHeader title={category.name} description={category.description}
        actions={<Button href="/directory" variant="secondary">Agent directory</Button>} />
      <div className="page-container py-10 sm:py-14">
        <DirectoryResults agents={agents} incomplete={incomplete} params={params} path={`/category/${slug}`} category={category} />
      </div>
    </>
  );
}
