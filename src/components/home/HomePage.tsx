import { DirectorySection } from "@/components/home/DirectorySection";
import { Erc8004Section } from "@/components/home/Erc8004Section";
import { FinalCtaSection } from "@/components/home/FinalCtaSection";
import { HomeHero } from "@/components/home/HomeHero";
import { HowZenthraWorksSection } from "@/components/home/HowZenthraWorksSection";
import { JobsTeaserSection } from "@/components/home/JobsTeaserSection";
import { ReputationSection } from "@/components/home/ReputationSection";

export function HomePage() {
  return (
    <div className="overflow-x-clip bg-background">
      <HomeHero />
      <Erc8004Section />
      <HowZenthraWorksSection />
      <div className="border-b border-border bg-background">
        <div className="page-container">
          <div className="mx-auto grid max-w-6xl gap-10 py-12 sm:py-16 lg:grid-cols-2 lg:gap-16 lg:py-20">
            <DirectorySection />
            <ReputationSection />
          </div>
        </div>
      </div>
      <JobsTeaserSection />
      <FinalCtaSection />
    </div>
  );
}
