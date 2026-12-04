import { HTTPFacilitatorClient, x402ResourceServer } from "@x402/core/server";
import { ExactHederaScheme } from "@x402/hedera/exact/server";

export interface ResourceServerOptions {
  blockyUrl?: string;
  network?: "hedera:testnet" | "hedera:mainnet";
  asset?: string;
  decimals?: number;
}

let ready: Promise<x402ResourceServer> | null = null;
let readyKey = "";

/** One shared x402 resource server backed by Blocky402; initialised once. */
export function getResourceServer(opts: ResourceServerOptions = {}): Promise<x402ResourceServer> {
  const blockyUrl = (opts.blockyUrl ?? process.env.BLOCKY402_URL ?? "https://api.testnet.blocky402.com").replace(
    /\/$/,
    "",
  );
  const network = opts.network ?? "hedera:testnet";
  const asset = opts.asset ?? process.env.PAYMENT_ASSET ?? "0.0.0";
  const decimals = opts.decimals ?? Number(process.env.PAYMENT_DECIMALS ?? (asset === "0.0.0" ? 8 : 6));
  const key = `${blockyUrl}|${network}|${asset}|${decimals}`;

  if (!ready || readyKey !== key) {
    readyKey = key;
    ready = (async () => {
      const facilitator = new HTTPFacilitatorClient({ url: blockyUrl, timeoutMs: 60_000 });
      const server = new x402ResourceServer(facilitator);
      server.register(
        "hedera:*",
        new ExactHederaScheme({
          defaultAssets: {
            [network]: { asset, decimals },
          },
        }),
      );
      await server.initialize();
      return server;
    })().catch((err) => {
      ready = null;
      throw err;
    });
  }
  return ready;
}

/** Reset cached server (tests). */
export function resetResourceServer() {
  ready = null;
  readyKey = "";
}
