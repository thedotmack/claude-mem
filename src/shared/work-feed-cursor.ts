// A page cursor names the final authorized row in the server's sort order. The
// viewer can advance from the new final row when a pushed item displaces it.
export function encodeFeedCursor(atEpoch: number, key: string, rank?: number): string {
  const tuple = rank === undefined ? [atEpoch, key] : [rank, atEpoch, key]
  const bytes = new TextEncoder().encode(JSON.stringify(tuple))
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}
