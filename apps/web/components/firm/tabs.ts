/** My firm's tabs besides the overview. Kept apart from the view so the server can check an address against them. */
export const FIRM_TAB_NAMES = ["agents", "earnings", "money", "approvals"] as const;
export const isFirmTab = (v: string): v is (typeof FIRM_TAB_NAMES)[number] => (FIRM_TAB_NAMES as readonly string[]).includes(v);
