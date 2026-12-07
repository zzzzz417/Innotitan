const USER_ID_KEYS = new Set([
  'userId',
  'uid',
  'ownerUserId',
  'assignedUserId',
  'redeemedByUserId',
  'ssoUserId',
  'sso_user_id',
  'user_id',
]);

const canonicalUserIdPattern = /^[1-9]\d*$/;
const maxSignedBigIntUserId = 9_223_372_036_854_775_807n;

function isCanonicalUserId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    canonicalUserIdPattern.test(value) &&
    BigInt(value) <= maxSignedBigIntUserId
  );
}

/** Reject responses that already rounded an SSO/CAD identity through JSON numbers. */
export function assertCanonicalUserIds(value: unknown): void {
  const visited = new WeakSet<object>();

  const visit = (candidate: unknown): void => {
    if (typeof candidate !== 'object' || candidate === null || visited.has(candidate)) return;
    visited.add(candidate);

    if (Array.isArray(candidate)) {
      candidate.forEach(visit);
      return;
    }

    for (const [key, fieldValue] of Object.entries(candidate)) {
      if (USER_ID_KEYS.has(key) && fieldValue != null) {
        if (!isCanonicalUserId(fieldValue)) {
          throw new TypeError(`API 返回了非字符串用户 ID：${key}`);
        }
      }
      visit(fieldValue);
    }
  };

  visit(value);
}
