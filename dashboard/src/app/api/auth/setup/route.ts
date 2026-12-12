import { NextRequest, NextResponse } from 'next/server';
import { attachSessionCookie } from '@/lib/auth';
import { createAuthUser, hasAnyAuthUsers } from '@/lib/auth-users';
import { clientAddress, loginKeys, loginRetryAfterSeconds, recordLoginFailure } from '@/lib/login-limit';
import { forgetSetupCode, setupCodeAccepted } from '@/lib/setup-code';

export async function POST(req: NextRequest) {
  if (hasAnyAuthUsers()) {
    return NextResponse.json({ error: 'Authentication already configured' }, { status: 409 });
  }

  const body = await req.json().catch(() => ({}));

  // The first account is the owner. On a server made by the installer only the
  // person holding the setup code (shown at the end of the install) may create
  // it; wrong codes are limited like wrong passwords.
  const limitKeys = loginKeys('first-owner-setup', clientAddress(req.headers));
  const wait = loginRetryAfterSeconds(limitKeys);
  if (wait > 0) {
    return NextResponse.json({ error: 'Too many attempts' }, { status: 429, headers: { 'Retry-After': String(wait) } });
  }
  if (!setupCodeAccepted(String(body.setupCode ?? ''))) {
    recordLoginFailure(limitKeys);
    return NextResponse.json({ error: 'The setup code is not correct.' }, { status: 403 });
  }

  const username = String(body.username ?? '').trim().toLowerCase();
  const displayName = String(body.displayName ?? '').trim();
  const password = String(body.password ?? '');

  const created = createAuthUser({
    username,
    displayName,
    password,
    role: 'owner',
  });

  if ('error' in created) {
    return NextResponse.json({ error: created.error }, { status: 400 });
  }
  forgetSetupCode();

  const response = NextResponse.json({
    ok: true,
    user: {
      username: created.user.username,
      displayName: created.user.displayName,
      role: created.user.role,
    },
  });
  return attachSessionCookie(response, created.user);
}
