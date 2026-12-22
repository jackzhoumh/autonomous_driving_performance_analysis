import assert from 'node:assert/strict';
import test from 'node:test';
import {assessDecision} from './assessment.mjs';

test('review requires independent evidence and only permits explicitly allowed deviations', () => {
  const required = {deviationAllowed: false};
  const review = {status: 'pass', author: 'author', reviewer: 'reviewer', reason: 'checked clause'};
  assert.equal(assessDecision(required, review, true), true);
  assert.equal(assessDecision(required, review, false), false);
  assert.equal(assessDecision(required, {...review, reviewer: review.author}, true), false);
  const waiver = {...review, status: 'approved-deviation', risk: 'recorded risk',
    mitigation: 'verified mitigation', approver: 'independent', recheck: 'source change', expires: '2030-01-01'};
  const beforeExpiry = Date.parse('2029-01-01');
  assert.equal(assessDecision(required, waiver, true, beforeExpiry), false);
  assert.equal(assessDecision({deviationAllowed: true}, waiver, true, beforeExpiry), true);
  assert.equal(assessDecision({deviationAllowed: true}, waiver, true, Date.parse(waiver.expires)), false);
});
