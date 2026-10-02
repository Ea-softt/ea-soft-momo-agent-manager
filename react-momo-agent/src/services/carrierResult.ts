export function matchedCarrierResult(snapshot: { recordReference?: string; outcome?: string }, pendingReference: string): 'SUCCESSFUL' | 'FAILED' | null {
  if (snapshot.recordReference !== pendingReference) return null;
  return snapshot.outcome === 'SUCCESSFUL' || snapshot.outcome === 'FAILED' ? snapshot.outcome : null;
}
