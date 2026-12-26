import Link from 'next/link';
import { sql, like, or, desc } from 'drizzle-orm';
import { db } from '@/lib/db';
import { animes } from '@/lib/schema';
import { escapeLike } from '@/lib/server/catalog/domain/recommendation';
import {
  actionBatchAnimes,
  actionDeleteAnime,
  actionToggleAnime,
} from '../actions';
import { requireAdminOrNotFound } from '../auth';
import { AdminPagination } from '@/components/admin/admin-pagination';
import { AnimesBatchList } from '@/components/admin/animes-batch-list';

import { IconPlus, IconSearch } from '@/components/icons';

export const dynamic = 'force-dynamic';

export default async function AdminAnimesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireAdminOrNotFound();
  const sp = await searchParams;
  const q = typeof sp.q === 'string' ? sp.q.trim().slice(0, 100) : '';
  const page = Math.max(1, parseInt(String(sp.page || '1'), 10) || 1);
  const ok = typeof sp.ok === 'string' ? sp.ok : '';
  const err = typeof sp.error === 'string' ? sp.error : '';
  const n = typeof sp.n === 'string' ? sp.n : '';
  const limit = 30;
  const offset = (page - 1) * limit;
  const pattern = q ? `%${escapeLike(q)}%` : '';
  const where = q
    ? or(like(animes.title, pattern), like(animes.titleJapanese, pattern))
    : undefined;

  const rows = await db
    .select({
      id: animes.id,
      title: animes.title,
      isActive: animes.isActive,
      viewCount: animes.viewCount,
      cover: animes.cover,
    })
    .from(animes)
    .where(where)
    .orderBy(desc(animes.id))
    .limit(limit)
    .offset(offset);

  const [countRow] = await db
    .select({ count: sql<number>`count(*)` })
    .from(animes)
    .where(where);
  const total = Number(countRow.count);
  const totalPages = Math.max(1, Math.ceil(total / limit));

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <p className="font-meta mb-2">里番管理</p>
          <h1 className="section-title text-3xl text-ink">里番片库</h1>
          <p className="mt-2 font-ui text-sm text-soft leading-relaxed">
            管理全站里番视频、封面与状态。支持勾选多部作品批量上架、下架或删除。
          </p>
        </div>
        <Link href="/admin/animes/new" className="btn-ink !text-[13px]">
          <IconPlus size={14} />
          新建里番
        </Link>
      </div>

      {ok.startsWith('batch_') && (
        <div className="notice-success">
          批量操作完成{n ? `（${n} 条）` : ''}
        </div>
      )}
      {err === 'batch_empty' && (
        <div className="notice-error">
          请先勾选条目
        </div>
      )}

      <form className="surface-card p-3 sm:p-4 flex flex-col sm:flex-row gap-2">
        <div className="relative flex-1 sm:max-w-sm">
          <label htmlFor="anime-search" className="sr-only">
            搜索里番
          </label>
          <input
            id="anime-search"
            name="q"
            defaultValue={q}
            placeholder="搜索里番标题或日文原名"
            className="admin-input pl-8"
          />
          <IconSearch size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
        </div>
        <button type="submit" className="btn-ink !text-[13px]">
          搜索
        </button>
        {q && (
          <Link href="/admin/animes" className="btn-ghost !text-[13px]">
            清除
          </Link>
        )}
      </form>

      <AnimesBatchList
        rows={rows.map((row) => ({
          id: row.id,
          title: row.title,
          isActive: !!row.isActive,
          viewCount: Number(row.viewCount ?? 0),
          cover: row.cover,
        }))}
        batchAction={actionBatchAnimes}
        toggleAction={actionToggleAnime}
        deleteAction={actionDeleteAnime}
      />

      <AdminPagination
        page={page}
        totalPages={totalPages}
        total={total}
        basePath="/admin/animes"
        query={{ q: q || undefined }}
      />
    </div>
  );
}
