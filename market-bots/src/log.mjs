/** One line per event, with the time, so `docker compose logs` reads like a trading tape. */
export function log(message) {
  console.log(`${new Date().toISOString().slice(11, 19)}  ${message}`);
}

/** 3601.164 → "3,601.16"; 0.1204 → "0.1204". */
export const price = (value) =>
  value >= 1 ? value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : value.toLocaleString('en-US', { maximumSignificantDigits: 4 });

export const amount = (value) => value.toLocaleString('en-US', { maximumFractionDigits: value >= 100 ? 0 : 4 });
