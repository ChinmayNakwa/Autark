import { describe, expect, it } from "vitest";
import { endpointBlockedReason, isPrivateAddress } from "../src/endpointGuard.js";

describe("isPrivateAddress", () => {
  it.each(["127.0.0.1", "10.0.0.1", "192.168.1.1", "172.16.0.1", "::1", "fc00::1", "::ffff:127.0.0.1"])(
    "%s is private",
    (ip) => expect(isPrivateAddress(ip)).toBe(true),
  );
  it.each(["8.8.8.8", "1.1.1.1"])("%s is public", (ip) => expect(isPrivateAddress(ip)).toBe(false));
});

describe("endpointBlockedReason", () => {
  it("blocks localhost and credentials", async () => {
    expect(await endpointBlockedReason("http://localhost:4021/x", false)).toMatch(/private/);
    expect(await endpointBlockedReason("https://user:pw@example.com/a", true)).toMatch(/credentials/);
    expect(await endpointBlockedReason("file:///etc/passwd", true)).toMatch(/http/);
    expect(await endpointBlockedReason("not a url", true)).toMatch(/valid URL/);
  });

  it("allows private when opted in", async () => {
    expect(await endpointBlockedReason("http://localhost:4021/x", true)).toBeNull();
  });

  it("allows a public IP", async () => {
    expect(await endpointBlockedReason("https://8.8.8.8/fx", false)).toBeNull();
  });
});
