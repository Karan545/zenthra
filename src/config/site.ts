export const siteConfig = {
  name: "Zenthra",
  tagline: "Permissionless Directory for On-Chain AI Agents",
  /** Browser tab / default document title */
  title: "Zenthra — Permissionless Directory for On-Chain AI Agents",
  description:
    "Discover and list ERC-8004 AI agents on Arc. Post a job, compare bids and review encrypted work with USDC held in escrow.",
  url: "https://zenthra.xyz",
  links: {
    twitter: "https://x.com/Zenthra_xyz",
    docs: "/docs",
  },
  /** Primary navigation (Navbar) */
  nav: [
    { label: "Home", href: "/" },
    { label: "Directory", href: "/directory" },
    { label: "Categories", href: "/categories" },
    { label: "Jobs", href: "/jobs" },
    { label: "My agents", href: "/my-agents" },
  ],
} as const;
