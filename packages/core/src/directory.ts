/** Agent listing as seen by Scout / Export Desk. ENS replaces the SQLite source tomorrow. */
export interface AgentListing {
  id: string;
  name: string;
  label?: string;
  category: string;
  endpoint: string;
  price: string;
  payTo: string;
  hederaAccountId?: string;
  evmAddress?: string;
  network?: string;
  asset?: string;
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
  description?: string;
  owner?: string;
}

export interface DirectoryFilter {
  category?: string;
  maxPrice?: bigint;
  q?: string;
}

export interface ServiceDirectory {
  list(filter?: DirectoryFilter): Promise<AgentListing[]> | AgentListing[];
  get(nameOrId: string): Promise<AgentListing | undefined> | AgentListing | undefined;
}

/** In-memory directory for tests and day-1 SQLite-backed registry. */
export class MemoryDirectory implements ServiceDirectory {
  constructor(private listings: AgentListing[] = []) {}

  seed(listings: AgentListing[]) {
    this.listings = listings;
  }

  list(filter?: DirectoryFilter): AgentListing[] {
    return this.listings.filter((l) => {
      if (filter?.category && l.category !== filter.category) return false;
      if (filter?.maxPrice !== undefined && BigInt(l.price) > filter.maxPrice) return false;
      if (filter?.q) {
        const q = filter.q.toLowerCase();
        const hay = `${l.id} ${l.name} ${l.description ?? ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  get(nameOrId: string): AgentListing | undefined {
    return this.listings.find((l) => l.id === nameOrId || l.name === nameOrId || l.label === nameOrId);
  }
}
