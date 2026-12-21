/**
 * Why a portal page sent a visitor to the login page. proxy.ts must let a
 * redirect with a reason through instead of sending the session home again.
 */
export const LOGIN_REASONS = {
  "signed-out": "You've been signed out. Please sign in again.",
  "no-access": "This login no longer has access to the business portal. Sign in with another one, or get in touch with me.",
} as const;

export type LoginReason = keyof typeof LOGIN_REASONS;

export const portalLoginPath = (reason: LoginReason) => `/portal/login?reason=${reason}`;

export function loginReason(params: { get(name: string): string | null }): LoginReason | null {
  const reason = params.get("reason");
  return reason !== null && Object.hasOwn(LOGIN_REASONS, reason) ? (reason as LoginReason) : null;
}
