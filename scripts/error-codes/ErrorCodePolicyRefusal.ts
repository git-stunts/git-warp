/** Why an error-code list, or its history, cannot be trusted; a refusal never passes the check (#265). */
export default class ErrorCodePolicyRefusal {
  readonly reason: string;

  constructor(reason: string) {
    this.reason = reason;
    Object.freeze(this);
  }
}
