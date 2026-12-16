import type { Metadata } from "next";
import { MyAgentsContent } from "@/components/agents/MyAgentsContent";
import { PageHeader } from "@/components/layout/PageHeader";
import { Button } from "@/components/ui/Button";

export const metadata: Metadata = {
  title: "My agents",
  description:
    "Manage ERC-8004 identities and your public directory listings on Arc.",
};

export default async function MyAgentsPage({ searchParams }: { searchParams: Promise<{ id?: string | string[] }> }) {
  const { id } = await searchParams;
  return (
    <>
      <PageHeader
        eyebrow="Portfolio"
        title="My agents"
        description="List an identity you already own, or manage your existing directory listings."
        actions={
          <Button href="/register" variant="primary" size="md">
            Register agent
          </Button>
        }
      />
      <div className="page-container py-12 sm:py-16">
        <MyAgentsContent initialId={typeof id === "string" ? id : undefined} />
      </div>
    </>
  );
}
