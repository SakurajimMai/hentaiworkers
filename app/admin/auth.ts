import { cache } from 'react';
import { notFound } from 'next/navigation';
import { getIdentityService } from '@/lib/server/identity';
import type { UserRecord } from '@/lib/server/identity/ports/user-repository';
import { isAuthRequiredError } from '@/lib/server/shared/errors';

/**
 * Verify the admin session against the database (`is_active`, `role === 'admin'`,
 * and `session_version`), translating unauthorized errors into a stealth 404.
 */
export async function verifyAdminOrNotFound(
  loadAdmin: () => Promise<UserRecord> = () => getIdentityService().requireAdmin(),
  triggerNotFound: () => never = notFound,
): Promise<UserRecord> {
  try {
    return await loadAdmin();
  } catch (error) {
    if (isAuthRequiredError(error)) {
      triggerNotFound();
    }
    throw error;
  }
}

/**
 * Per-request cached admin verification so `app/admin/layout.tsx` and child
 * `app/admin/**\/page.tsx` routes share one database lookup per render.
 */
export const requireAdminOrNotFound: () => Promise<UserRecord> = cache(() =>
  verifyAdminOrNotFound(),
);
