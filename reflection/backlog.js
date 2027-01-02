export const capacity = 500;
export const highWater = Math.ceil(capacity * 0.8);

// Count only eligible, unprocessed signals, including unfinished prior windows.
export function reviewInterval(freshCount) {
  const hours = freshCount >= 240 ? 1 : freshCount >= 120 ? 3 : freshCount >= 48 ? 6 : 12;
  return hours * 3_600_000;
}

// Pool pressure may open a window, never authorize an old signal by itself.
export function shouldOpen(arrivals, liveSize, correction) {
  return arrivals.length > 0 && (liveSize >= highWater || arrivals.length >= 20 ||
    new Set(arrivals.map(row => row.sid)).size >= 3 || arrivals.some(row => correction.test(row.text)));
}
