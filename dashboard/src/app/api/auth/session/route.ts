import { NextRequest, NextResponse } from 'next/server';
import { getSessionUserFromRequest } from '@/lib/auth';
import { hasAnyAuthUsers } from '@/lib/auth-users';
import { setupCodeRequired } from '@/lib/setup-code';

export async function GET(req: NextRequest) {
  const user = getSessionUserFromRequest(req);
  const setupRequired = !hasAnyAuthUsers();
  return NextResponse.json({
    setupRequired,
    // Whether creating the first account asks for the installer's setup code.
    setupCodeRequired: setupRequired && setupCodeRequired(),
    authenticated: !!user,
    user: user ? {
      username: user.username,
      displayName: user.displayName,
      role: user.role,
    } : null,
  });
}
