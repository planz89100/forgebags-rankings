import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { compareWallets, previousWeekStart, weekDate, weekSeconds } from "../shared/ranking.mjs";

const quantity = (number) => "0x" + number.toString(16);
const hashPattern = /^0x[0-9a-f]{64}$/i;
const walletPattern = /^0x[0-9a-f]{40}$/i;
const maxParallel = 8;
const minRequestInterval = 125;

export function mainnetRpc(url = "https://ethereum-rpc.publicnode.com") {
  if (new URL(url).protocol !== "https:") throw new Error("Expected an HTTPS Ethereum mainnet RPC.");
  let nextStart = 0;
  return async (method, params) => {
    for (let attempt = 0; attempt < 6; attempt++) {
      const start = Math.max(Date.now(), nextStart);
      nextStart = start + minRequestInterval;
      await delay(Math.max(start - Date.now(), 0));
      try {
        const response = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
          signal: AbortSignal.timeout(30000)
        });
        if (!response.ok) throw new Error("RPC HTTP " + response.status);
        const data = await response.json();
        if (data.error || data.result == null) throw new Error("RPC returned no result for " + method);
        return data.result;
      } catch {
        if (attempt === 5) throw new Error("Ethereum RPC failed repeatedly for " + method + " " + (params[0] ?? ""));
        await delay(Math.min(30000, 1000 * 2 ** attempt) + Math.random() * 1000);
      }
    }
  };
}

export async function firstBlockAt(rpc, timestamp, finalized) {
  let low = 0;
  let high = finalized;
  while (low < high) {
    const midpoint = Math.floor((low + high) / 2);
    const block = await rpc("eth_getBlockByNumber", [quantity(midpoint), false]);
    const blockTime = Number(block.timestamp);
    if (!Number.isSafeInteger(blockTime) || Number(block.number) !== midpoint) {
      throw new Error("Invalid block data while finding weekly boundaries.");
    }
    if (blockTime < timestamp) low = midpoint + 1;
    else high = midpoint;
  }
  return low;
}

export async function countSuccessfulSenders(rpc, first, last, progress = () => {}) {
  const counts = new Map();
  const failures = new AbortController();
  let next = first;
  let finished = 0;
  async function scan() {
    while (!failures.signal.aborted && next <= last) {
      const number = next++;
      const blockId = quantity(number);
      const receipts = await rpc("eth_getBlockReceipts", [blockId]);
      if (!Array.isArray(receipts)) throw new Error("Invalid receipts for block " + number);
      for (const receipt of receipts) {
        if (Number(receipt.blockNumber) !== number || !walletPattern.test(receipt.from) ||
            !["0x0", "0x1"].includes(receipt.status)) {
          throw new Error("Invalid receipt in block " + number);
        }
        if (receipt.status === "0x1") {
          const wallet = receipt.from.toLowerCase();
          counts.set(wallet, (counts.get(wallet) ?? 0) + 1);
        }
      }
      finished++;
      if (finished % 1000 === 0 || finished === last - first + 1) progress(finished, last - first + 1);
    }
  }
  const scans = Array.from({ length: maxParallel }, async () => {
    try {
      await scan();
    } catch (error) {
      failures.abort();
      throw error;
    }
  });
  const results = await Promise.allSettled(scans);
  const failed = results.find(({ status }) => status === "rejected");
  if (failed) throw failed.reason;
  return counts;
}

async function run() {
  const [date, ...extra] = process.argv.slice(2);
  const now = Date.now();
  const start = date ? Date.parse(date + "T00:00:00Z") / 1000 : previousWeekStart(now);
  if (extra.length || !Number.isSafeInteger(start) || (date && weekDate(start) !== date) ||
      start % weekSeconds !== 4 * 86400 || now < (start + weekSeconds + 7200) * 1000) {
    throw new Error("Use a Monday YYYY-MM-DD at least two hours after that week ended.");
  }
  const rpc = mainnetRpc(process.env.ETHEREUM_MAINNET_RPC_URL);
  if (await rpc("eth_chainId", []) !== "0x1") throw new Error("The RPC is not Ethereum mainnet.");
  const finalized = await rpc("eth_getBlockByNumber", ["finalized", false]);
  const head = Number(finalized.number);
  if (!Number.isSafeInteger(head) || Number(finalized.timestamp) < start + weekSeconds) {
    throw new Error("Ethereum mainnet has not finalized the end of the selected week.");
  }

  const first = await firstBlockAt(rpc, start, head);
  const after = await firstBlockAt(rpc, start + weekSeconds, head);
  if (after <= first) throw new Error("The selected week has no Ethereum blocks.");
  const [firstBlock, lastBlock] = await Promise.all([first, after - 1].map(
    (number) => rpc("eth_getBlockByNumber", [quantity(number), false])
  ));
  if (!hashPattern.test(firstBlock.hash) || !hashPattern.test(lastBlock.hash)) throw new Error("Missing boundary block hash.");
  const counts = await countSuccessfulSenders(rpc, first, after - 1,
    (done, total) => console.log("Scanned " + done + " of " + total + " finalized blocks."));
  const wallets = [...counts].map(([wallet, successfulTransactions]) => ({ wallet, successfulTransactions }))
    .sort(compareWallets).slice(0, 25);
  if (wallets.length !== 25 || wallets.some(({ wallet }) => /^0x0{40}$/.test(wallet))) {
    throw new Error("The complete scan did not produce 25 valid rankings.");
  }

  const folder = new URL("../rankings/", import.meta.url);
  const dateKey = weekDate(start);
  await mkdir(folder, { recursive: true });
  await writeFile(new URL(dateKey + ".json", folder), JSON.stringify({
    chainId: 1, weekStart: start, firstBlock: first, lastBlock: after - 1,
    firstBlockHash: firstBlock.hash, lastBlockHash: lastBlock.hash, wallets
  }, null, 2) + "\n");
  console.log("Wrote rankings/" + dateKey + ".json");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await run();
