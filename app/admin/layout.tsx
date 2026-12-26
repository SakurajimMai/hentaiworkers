import { actionLogout } from './actions';
import { requireAdminOrNotFound } from './auth';
import { AdminHeader } from '@/components/admin/admin-header';
import { getSiteSeo } from '@/lib/server/site-metadata';

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  // Verify the session against the database (active admin + current session_version) and answer
  // with Next.js native notFound() whenever unauthorized.
  const admin = await requireAdminOrNotFound();
  const seo = await getSiteSeo().catch(() => ({ title: 'AnimeStream' }));

  return (
    <div className="min-h-dvh bg-background text-foreground">
      <a href="#admin-main" className="skip-link">
        跳到主要内容
      </a>
      <AdminHeader username={admin.username} logoutAction={actionLogout} siteTitle={seo.title || 'AnimeStream'} />
      <div id="admin-main" className="admin-shell py-8 pb-14">
        {children}
      </div>
    </div>
  );
}
