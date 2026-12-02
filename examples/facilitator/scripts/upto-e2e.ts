/**
 * End-to-end proof for the upto scheme on testnet (STE-60).
 *
 * Buyer builds and signs an upto payload, then the UptoStellarScheme verifies
 * it and settles a partial amount on-chain. Run against testnet with the
 * Phase 1 keys. Not part of the automated test suite (needs live keys + RPC).
 *
 *   pnpm --filter @x402-stellar/facilitator upto-e2e
 *
 * Env, all read from this package's .env: BUYER_SECRET, FACILITATOR_SECRET (or
 * FACILITATOR_STELLAR_PRIVATE_KEY), MERCHANT_ADDRESS, UPTO_CONTRACT_ID (or
 * CONTRACT_ID), optional STELLAR_RPC_URL, STELLAR_NETWORK, ASSET_CODE,
 * ASSET_ISSUER, CAP, ACTUAL. The script plays the buyer as well as the
 * facilitator, which is why it needs a buyer key the service itself never sees.
 */
import { Asset, Keypair } from "@stellar/stellar-sdk";
import type { PaymentPayload, PaymentRequirements } from "@x402/core/types";
import { getNetworkPassphrase } from "@x402/stellar";

import { buildUptoPayload } from "@x402-stellar/upto/client";
import { UptoStellarScheme } from "@x402-stellar/upto/facilitator";

function req(name: string, fallback?: string): string {
  const v = process.env[name] ?? fallback;
  if (!v) throw new Error(`Missing env var ${name}`);
  return v;
}

const network = (process.env.STELLAR_NETWORK ?? "stellar:testnet") as `${string}:${string}`;
const rpcUrl = process.env.STELLAR_RPC_URL ?? "https://soroban-testnet.stellar.org";
const buyerSecret = req("BUYER_SECRET");
const facilitatorSecret = req("FACILITATOR_SECRET", process.env.FACILITATOR_STELLAR_PRIVATE_KEY);
const merchant = req("MERCHANT_ADDRESS");
const contractId = req("UPTO_CONTRACT_ID", process.env.CONTRACT_ID);

const passphrase = getNetworkPassphrase(network);
const asset = new Asset(
  process.env.ASSET_CODE ?? "USDC",
  process.env.ASSET_ISSUER ?? "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
);
const assetContractId = asset.contractId(passphrase);

const cap = BigInt(process.env.CAP ?? 10_000_000); // 1 USDC
const actual = BigInt(process.env.ACTUAL ?? 4_000_000); // 0.4 USDC

const requirements: PaymentRequirements = {
  scheme: "upto",
  network,
  asset: assetContractId,
  amount: cap.toString(),
  payTo: merchant,
  maxTimeoutSeconds: 60,
  extra: {},
};

async function main(): Promise<void> {
  console.log("Building buyer upto payload (signs settle auth entry offline)...");
  const uptoPayload = await buildUptoPayload({
    buyerSecret,
    contractId,
    payTo: merchant,
    asset: assetContractId,
    maxAmount: cap,
    rpcUrl,
    network,
    facilitatorAddress: Keypair.fromSecret(facilitatorSecret).publicKey(),
  });

  const payload: PaymentPayload = {
    x402Version: 2,
    accepted: requirements,
    payload: uptoPayload as unknown as Record<string, unknown>,
  };

  const scheme = new UptoStellarScheme({
    contractId,
    facilitatorSecret,
    rpcUrl,
    network,
  });

  console.log("verify...");
  const verify = await scheme.verify(payload, requirements);
  console.log("  ", JSON.stringify(verify));
  if (!verify.isValid) throw new Error(`verify rejected: ${verify.invalidReason}`);

  // What the resource server does through `setSettlementOverrides`: core
  // rewrites `requirements.amount` for the settle call only, so the cap the
  // buyer signed is untouched and only the charge comes down.
  console.log(`settle ${actual} of cap ${cap}...`);
  const settle = await scheme.settle(payload, { ...requirements, amount: actual.toString() });
  console.log("  ", JSON.stringify(settle));
  if (!settle.success) throw new Error(`settle failed: ${settle.errorReason}`);

  console.log(`OK. tx ${settle.transaction}, settled ${settle.amount}, payer ${settle.payer}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
