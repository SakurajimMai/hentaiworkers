import { getIdentityService } from '@/lib/server/identity';
import { meError, meJson } from './http';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const user = await getIdentityService().getCurrentUser();
    if (!user) {
      return meJson({ user: null });
    }
    return meJson({
      user: {
        id: user.id,
        username: user.username,
        displayName: user.displayName,
        role: user.role,
      },
    });
  } catch (error) {
    return meError(error);
  }
}
