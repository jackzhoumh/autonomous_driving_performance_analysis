export function assessDecision(
  rule: {deviationAllowed: boolean},
  decision: {status: string; reason: string; author: string; reviewer: string;
    risk?: string; mitigation?: string; approver?: string; recheck?: string; expires?: string},
  evidenceVerified: boolean, now?: number,
): boolean;
