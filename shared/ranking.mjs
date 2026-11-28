export const weekSeconds = 7 * 86400;
const mondayOffset = 4 * 86400;

export function previousWeekStart(time) {
  const timestamp = Math.floor(time / 1000);
  return Math.floor((timestamp - mondayOffset) / weekSeconds) * weekSeconds + mondayOffset - weekSeconds;
}

export function weekDate(timestamp) {
  return new Date(timestamp * 1000).toISOString().slice(0, 10);
}

export function compareWallets(a, b) {
  return b.successfulTransactions - a.successfulTransactions || (a.wallet < b.wallet ? -1 : a.wallet > b.wallet ? 1 : 0);
}
