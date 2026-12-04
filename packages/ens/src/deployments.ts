/**
 * ENSv2 on Ethereum Sepolia, from docs.ens.domains/learn/deployments, each checked on-chain and against its verified
 * source on Sourcify (2026-12-04). Sepolia runs ENSv2; the v1 Sepolia contracts are no longer used.
 */
export const SEPOLIA_ENS = {
  chainId: 11155111,
  ethRegistrar: "0xf633e7fc17e2bbe0d0965d18ec1821dcb754a3d3",
  ethRegistry: "0xd4ebcbbdf463c9c45784603db0ddd499bc44a8b4",
  universalResolver: "0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe",
  permissionedResolverImpl: "0x115eb53f0c60696633855f90b138178fb40b2b2c",
  verifiableFactory: "0xda70306c98e97ece36f997a21368e53298572991",
  /** Registration is paid in an ERC-20; on Sepolia this mock mints to anyone. */
  mockUsdc: "0x240b0316df57887dbbe58b586508b19e633a14aa",
} as const;
