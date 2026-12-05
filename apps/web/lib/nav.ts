export type NavItem = { href: string; label: string };

/** The top bar shows the sections; the open section's pages show as tabs on a second row. */
export type NavSection = { label: string; items: NavItem[] };

export const NAV_SECTIONS: NavSection[] = [
  // The signed-in user's own firm. Autark's own is under "Autark's fleet".
  { label: "My firm", items: [{ href: "/firm", label: "My firm" }] },
  { label: "Marketplace", items: [{ href: "/marketplace", label: "Marketplace" }] },
  {
    label: "Agents",
    items: [
      { href: "/run", label: "Run task" },
      { href: "/sell", label: "Sell" },
    ],
  },
  {
    label: "Activity",
    items: [
      { href: "/ledger", label: "Ledger" },
      { href: "/flow", label: "Money flow" },
      { href: "/sales", label: "Seller sales" },
    ],
  },
  {
    label: "Autark's fleet",
    items: [
      { href: "/desk", label: "Export Desk" },
      { href: "/fleet", label: "Fleet" },
      { href: "/cfo", label: "CFO" },
      { href: "/governance", label: "Governance" },
    ],
  },
];

export const NAV_ITEMS: NavItem[] = NAV_SECTIONS.flatMap((s) => s.items);

export const isActive = (pathname: string, href: string) => pathname === href || pathname.startsWith(`${href}/`);

/** The section the current page belongs to, if any (the home page has none). */
export const sectionFor = (pathname: string) => NAV_SECTIONS.find((s) => s.items.some((i) => isActive(pathname, i.href)));
