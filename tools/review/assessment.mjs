/** Evaluate one clause against a source-bound decision and its verified evidence. */
export function assessDecision(rule, decision, evidenceVerified, now = Date.now()) {
  if (!evidenceVerified || !decision.reason || !decision.author || !decision.reviewer ||
      decision.author === decision.reviewer) return false;
  if (decision.status === 'pass' || decision.status === 'not-applicable') return true;
  return decision.status === 'approved-deviation' && rule.deviationAllowed === true &&
      Boolean(decision.risk && decision.mitigation && decision.approver && decision.recheck) &&
      decision.approver !== decision.author && Date.parse(decision.expires) > now;
}
