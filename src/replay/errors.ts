/** The replay result contract, per §3.3: distinguish expected business
 * outcomes ("no such member" is a legitimate answer, not a crash) from
 * hard failures the caller needs to debug. */

export type FailureType =
  | "locator_not_found"
  | "timeout"
  | "checkpoint_failed"
  | "unexpected_dialog"
  | "session_expired"
  | "policy_blocked"
  | "site_error"
  | "unknown";

export interface ReplaySuccess {
  status: "success";
  outputs: Record<string, string>;
  runId: string;
}

/** A named, declared outcome from the artifact's `outcomes[]` that isn't
 * the primary success path - e.g. "USERNAME_TAKEN". Distinct from
 * `failure`: this is an expected result the caller needs to know about,
 * not something that broke. */
export interface ReplayBusinessOutcome {
  status: "business_outcome";
  outcome: string;
  description: string;
  outputs: Record<string, string>;
  runId: string;
  step: string;
  /** Set when the artifact declares this outcome as escalatable - the
   * input param a human should be asked to correct so replay can retry. */
  retryParam?: string;
}

export interface ReplayFailure {
  status: "failure";
  failureType: FailureType;
  step: string;
  expected: string;
  observed: string;
  runId: string;
}

export type ReplayResult = ReplaySuccess | ReplayBusinessOutcome | ReplayFailure;
