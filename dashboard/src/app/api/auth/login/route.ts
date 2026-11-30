import { NextRequest, NextResponse } from 'next/server';
import { attachSessionCookie } from '@/lib/auth';
import { getAuthUserByUsername, hasAnyAuthUsers, spendPasswordCheckTime, verifyPassword } from '@/lib/auth-users';
import {
  clearLoginFailures, clientAddress, loginKeys, loginRetryAfterSeconds, recordLoginFailure,
} from '@/lib/login-limit';

export async function POST(req: NextRequest) {
  if (!hasAnyAuthUsers()) {
    return NextResponse.json({ error: 'Authentication setup required' }, { status: 503 });
  }

  const body = await req.json().catch(() => ({}));
  const username = String(body.username ?? '').trim().toLowerCase();
  const password = String(body.password ?? '');

  // Too many failed attempts for this account name or from this address:
  // refuse before looking at the password at all.
  const keys = loginKeys(username, clientAddress(req.headers));
  const wait = loginRetryAfterSeconds(keys);
  if (wait > 0) {
    return NextResponse.json(
      { error: 'Too many failed sign-in attempts. Try again later.', retryAfterSeconds: wait },
      { status: 429, headers: { 'Retry-After': String(wait) } },
    );
  }

  const user = getAuthUserByUsername(username);
  let ok = false;
  if (user && !user.disabled) {
    ok = verifyPassword(password, user);
  } else {
    // Spend the same time as a real check, so the response time does not show
    // whether the account name exists.
    spendPasswordCheckTime(password);
  }

  if (!user || !ok) {
    recordLoginFailure(keys);
    return NextResponse.json({ error: 'Invalid username or password' }, { status: 401 });
  }

  clearLoginFailures(username);
  const response = NextResponse.json({
    ok: true,
    user: { username: user.username, displayName: user.displayName, role: user.role },
  });
  return attachSessionCookie(response, user);
}
