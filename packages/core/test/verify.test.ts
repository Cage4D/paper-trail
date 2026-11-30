/**
 * resolveGroupRecipients against a malicious API (threat model: "a malicious API or relayer").
 * The chain is played by a fake EVM JSON-RPC that serves a real ABI-encoded EpochChanged receipt,
 * centreEpoch and pqcKeyStatus; the cards and keys are real (QoreSeal / QoreSign). The API's
 * answer (member list + cards) is what each test tampers with.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { encodeAbiParameters, encodeEventTopics, encodeFunctionResult, getAddress, parseAbi, type Hex } from "viem";
import { membersHash } from "../src/groups.js";
import { recipientCardFor } from "../src/register.js";
import { GroupVerificationError, resolveGroupRecipients, type GroupMember } from "../src/verify.js";
import { createRoleKey, type RoleKey } from "../src/keys.js";
import { toHex } from "../src/util.js";

const RPC = "https://evm.fake";
const REST = "https://rest.fake";
const CONTRACT = getAddress("0xbe6b208Bc8990a68740053Dad68624914812cf8F");
const OTHER_CONTRACT = getAddress("0x00000000000000000000000000000000000000bb");
const ABI = parseAbi([
  "event EpochChanged(address indexed board, bytes32 indexed centreId, uint64 epoch, bytes32 membersHash, bytes32 envelopeHash)",
  "function centreEpoch(address board, bytes32 groupId) view returns (uint64)",
  "function pqcKeyStatus(address account) view returns (bool registered, uint8 algorithmId, bytes pubkey)",
]);
const board = createRoleKey();
const [a1, a2] = [createRoleKey(), createRoleKey()];
const attacker = createRoleKey(); // the API's own key, registered on chain like anyone else's
const GROUP = `0x${"0a".repeat(32)}` as Hex;
const EPOCH_TX = `0x${"77".repeat(32)}` as Hex;
const registered = [board, a1, a2, attacker];
const member = (k: RoleKey, card = recipientCardFor(k)): GroupMember => ({ address: k.evm.toLowerCase(), roleAddress: k.address, card });

/** The chain as it really is: the board signed epoch 2 with members A1 and A2. */
function fakeChain(o: { epochOnChain?: number; logFrom?: Hex } = {}) {
  const signedHash = membersHash([a1.evm, a2.evm]);
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const body = JSON.parse(String(init?.body));
    const one = (r: { id: number; method: string; params: unknown[] }) => {
      if (r.method === "eth_getTransactionReceipt") {
        const topics = encodeEventTopics({ abi: ABI, eventName: "EpochChanged", args: { board: board.evm, centreId: GROUP } });
        const data = encodeAbiParameters([{ type: "uint64" }, { type: "bytes32" }, { type: "bytes32" }], [2n, signedHash, `0x${"ee".repeat(32)}`]);
        return {
          transactionHash: EPOCH_TX, blockHash: `0x${"11".repeat(32)}`, blockNumber: "0x10", transactionIndex: "0x0", from: board.evm, to: CONTRACT,
          cumulativeGasUsed: "0x1", gasUsed: "0x1", effectiveGasPrice: "0x1", contractAddress: null, logsBloom: `0x${"00".repeat(256)}`, status: "0x1", type: "0x2",
          logs: [{ address: o.logFrom ?? CONTRACT, topics, data, blockNumber: "0x10", transactionHash: EPOCH_TX, transactionIndex: "0x0", blockHash: `0x${"11".repeat(32)}`, logIndex: "0x0", removed: false }],
        };
      }
      if (r.method === "eth_call") {
        const { to, data } = r.params[0] as { to: string; data: Hex };
        if (to.toLowerCase() === CONTRACT.toLowerCase()) return encodeFunctionResult({ abi: ABI, functionName: "centreEpoch", result: BigInt(o.epochOnChain ?? 2) });
        const who = `0x${data.slice(-40)}`.toLowerCase();
        const k = registered.find((x) => x.evm.toLowerCase() === who);
        return encodeFunctionResult({ abi: ABI, functionName: "pqcKeyStatus", result: k ? [true, 1, toHex(k.pq.publicKey)] : [false, 0, "0x"] });
      }
      if (r.method === "eth_chainId") return "0x2648";
      throw new Error(`unexpected ${r.method}`);
    };
    const out = Array.isArray(body) ? body.map((r) => ({ jsonrpc: "2.0", id: r.id, result: one(r) })) : { jsonrpc: "2.0", id: body.id, result: one(body) };
    return new Response(JSON.stringify(out), { status: 200, headers: { "Content-Type": "application/json" } });
  });
}
/** The KEM registry (REST shape), for every registered key. */
const kemFetch = async (url: string) => {
  const addr = decodeURIComponent(url.split("/").pop()!);
  const k = registered.find((x) => x.address === addr);
  return k
    ? new Response(JSON.stringify({ found: true, key: { address: addr, algorithm_id: 2, algorithm_name: "ML-KEM-1024", public_key: Buffer.from(k.seal.mlkemPublicKey).toString("base64"), registered_height: "1" } }), { status: 200 })
    : new Response(JSON.stringify({ found: false }), { status: 200 });
};
const resolve = (members: GroupMember[], over: Partial<Parameters<typeof resolveGroupRecipients>[0]> = {}) =>
  resolveGroupRecipients({ evmRpc: RPC, rest: REST, contract: CONTRACT, board: board.evm, groupChainId: GROUP, epoch: 2, epochTx: EPOCH_TX, members, fetch: kemFetch, ...over });

afterEach(() => vi.restoreAllMocks());

describe("resolveGroupRecipients: the client trusts the chain, not the API", () => {
  it("accepts the honest member list and cards", async () => {
    fakeChain();
    const r = await resolve([member(a1), member(a2)]);
    expect(r.map((x) => toHex(x.mlkemPublicKey))).toEqual([toHex(a1.seal.mlkemPublicKey), toHex(a2.seal.mlkemPublicKey)]);
  });

  it("refuses when the API adds its own key to the team (the list no longer matches the board-signed membersHash)", async () => {
    fakeChain();
    await expect(resolve([member(a1), member(a2), member(attacker)])).rejects.toThrow(/does not match the board-signed membersHash/);
  });

  it("refuses when the API swaps a member's card for its own (the card doesn't verify against that member's on-chain keys)", async () => {
    fakeChain();
    const swapped = { ...member(a2), card: recipientCardFor(attacker) };
    await expect(resolve([member(a1), swapped])).rejects.toBeInstanceOf(GroupVerificationError);
    await expect(resolve([member(a1), swapped])).rejects.toThrow(/recipient card of .* does not verify against its on-chain keys/);
  });

  it("refuses a member list for an epoch that is no longer current on chain (e.g. before a removal)", async () => {
    fakeChain({ epochOnChain: 3 });
    await expect(resolve([member(a1), member(a2)])).rejects.toThrow(/no longer current/);
  });

  it("refuses an EpochChanged event emitted by some other contract", async () => {
    fakeChain({ logFrom: OTHER_CONTRACT });
    await expect(resolve([member(a1), member(a2)])).rejects.toThrow(/no matching EpochChanged event/);
  });
});
