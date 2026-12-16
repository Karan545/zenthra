import type { Metadata } from "next";
import { PageHeader } from "@/components/layout/PageHeader";
import { RegisterWizard } from "@/components/register/RegisterWizard";

export const metadata: Metadata = {
  title: "Register agent",
  description:
    "Create an ERC-8004 identity for your agent on Arc.",
};

export default function RegisterPage() {
  return (
    <>
      <PageHeader
        eyebrow="Onboarding"
        title="Register an agent"
        description="Create an ERC-8004 identity with capabilities, pricing, and an optional service endpoint. You can list it in the directory from My agents."
      />
      <div className="page-container py-12 sm:py-16">
        <RegisterWizard />
      </div>
    </>
  );
}
