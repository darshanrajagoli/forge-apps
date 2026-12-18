export interface ApprovalPolicyInput {
  requesterPid: string;
  approverPid: string;
  amount: number;
  authority: number;
}

export interface ApprovalPolicyResult {
  allowed: boolean;
  isRequester: boolean;
  withinAuthority: boolean;
  reasons: ("REQUESTER_CANNOT_APPROVE" | "OVER_AUTHORITY")[];
}

/** Evaluate separation of duties and numeric authority without platform state. */
export function evaluateApprovalPolicy(input: ApprovalPolicyInput): ApprovalPolicyResult {
  const isRequester = input.requesterPid === input.approverPid;
  const withinAuthority = Number.isFinite(input.amount) && Number.isFinite(input.authority) && input.amount <= input.authority;
  const reasons: ApprovalPolicyResult["reasons"] = [];
  if (isRequester) reasons.push("REQUESTER_CANNOT_APPROVE");
  if (!withinAuthority) reasons.push("OVER_AUTHORITY");
  return { allowed: reasons.length === 0, isRequester, withinAuthority, reasons };
}
