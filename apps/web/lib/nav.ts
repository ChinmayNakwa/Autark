/** `exact`: active on that address only, not on the pages under it. */
export type NavItem = { href: string; label: string; exact?: boolean };

/**
 * The top bar shows the sections; the open section's pages show as tabs on a second row. A `hidden` section stays out of
 * the top bar but still has its tabs: it is reached by a link.
 */
export type NavSection = { label: string; items: NavItem[]; hidden?: boolean };

export const NAV_SECTIONS: NavSection[] = [
  // The signed-in user's own firm.
  {
    label: "My firm",
    items: [
      { href: "/firm", label: "Overview", exact: true },
      { href: "/firm/agents", label: "Agents" },
      { href: "/firm/earnings", label: "Earnings" },
      { href: "/firm/money", label: "Money" },
      { href: "/firm/approvals", label: "Approvals" },
    ],
  },
  {
    label: "Marketplace",
    items: [
      { href: "/marketplace", label: "Agents" },
      { href: "/firms", label: "Firms" },
    ],
  },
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
  // How Autark's own firm runs, linked from its public page (/firms/autark).
  {
    label: "Autark's live fleet",
    hidden: true,
    items: [
      { href: "/desk", label: "Export Desk" },
      { href: "/fleet", label: "Fleet" },
      { href: "/cfo", label: "CFO" },
      { href: "/governance", label: "Governance" },
    ],
  },
];

export const NAV_ITEMS: NavItem[] = NAV_SECTIONS.flatMap((s) => s.items);

export const isActive = (pathname: string, href: string, exact?: boolean) => pathname === href || (!exact && pathname.startsWith(`${href}/`));

/** The section the current page belongs to, if any (the home page has none). */
export const sectionFor = (pathname: string) => NAV_SECTIONS.find((s) => s.items.some((i) => isActive(pathname, i.href, i.exact)));
