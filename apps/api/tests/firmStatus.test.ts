import { beforeEach, describe, expect, it } from "vitest";
import { db } from "../src/db.js";
import { listDeskEvents } from "../src/desk/hcs.js";
import { publishFirmStatus, statusFromBooks } from "../src/firm/status.js";

const ME = "0x1111111111111111111111111111111111111111";
const NAME = "acme.autark.eth";

describe("a firm's status from its own books", () => {
  it("is insolvent with no money left after spending, paused under an hour of runway, else active", () => {
    expect(statusFromBooks({ balance: "0", runwayDays: 0 }, 5n).status).toBe("insolvent");
    expect(statusFromBooks({ balance: "10", runwayDays: 0.02 }, 500n).status).toBe("paused");
    expect(statusFromBooks({ balance: "1000", runwayDays: 12 }, 5n).status).toBe("active");
  });

  it("is active for a new firm that has spent nothing, even with an empty or unknown wallet", () => {
    expect(statusFromBooks({ balance: "0", runwayDays: null }, 0n).status).toBe("active");
    expect(statusFromBooks({ balance: null, runwayDays: null }, 0n).status).toBe("active");
  });
});

describe("publishing it", () => {
  beforeEach(() => db.exec("DELETE FROM firm_status; DELETE FROM users; DELETE FROM sales"));

  it("writes one ledger event under the firm's name, and none again until the status changes", async () => {
    db.prepare("INSERT INTO users (address, agent_account_id) VALUES (?, ?)").run(ME, "0.0.5001");
    const before = listDeskEvents(1000).length;
    const first = await publishFirmStatus(ME, NAME, { balance: async () => 1_000n });
    expect(first?.status).toBe("active");
    expect(listDeskEvents(1000).length).toBe(before + 1);
    expect(await publishFirmStatus(ME, NAME, { balance: async () => 2_000n })).toBeNull();
    expect(listDeskEvents(1000).length).toBe(before + 1);
  });
});
