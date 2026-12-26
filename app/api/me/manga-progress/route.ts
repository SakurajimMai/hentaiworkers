import { NextRequest } from 'next/server';
import {
  assertTrustedOrigin,
  parseJsonObject,
  parsePositiveIntId,
} from '@/lib/server/http/request-guards';
import {
  deleteAllMangaProgress,
  listMangaProgress,
  mergeGuestMangaProgress,
} from '@/lib/server/manga-progress';
import { AppError } from '@/lib/server/shared/errors';
import { meError, meJson } from '../http';

export const dynamic = 'force-dynamic';

const MAX_CHAPTER_NUMBER = 100_000;
const MAX_PAGE_INDEX = 100_000;

export async function GET(req: NextRequest) {
  try {
    const limit = parseInt(req.nextUrl.searchParams.get('limit') || '50', 10);
    const data = await listMangaProgress(Number.isFinite(limit) ? limit : 50);
    return meJson({ data });
  } catch (error) {
    return meError(error);
  }
}

export async function POST(req: NextRequest) {
  try {
    assertTrustedOrigin(req);
    const body = await parseJsonObject(req);
    if (body.rows !== undefined && !Array.isArray(body.rows)) {
      throw new AppError('RESULT_INVALID', 'rows 必须是数组', 400);
    }
    const rawRows = (body.rows ?? []) as unknown[];
    const rows = rawRows.slice(0, 100).map((entry) => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        throw new AppError('RESULT_INVALID', '无效的阅读进度记录', 400);
      }
      const record = entry as Record<string, unknown>;
      const mangaId = parsePositiveIntId(record.mangaId, '无效的漫画 ID');
      if (typeof record.chapterNumber !== 'number' || !Number.isFinite(record.chapterNumber)) {
        throw new AppError('RESULT_INVALID', '无效的章节', 400);
      }
      const chapterNumber = Math.floor(record.chapterNumber);
      if (chapterNumber < 1 || chapterNumber > MAX_CHAPTER_NUMBER) {
        throw new AppError('RESULT_INVALID', '无效的章节', 400);
      }
      let pageIndex = 0;
      if (record.pageIndex !== undefined && record.pageIndex !== null) {
        if (typeof record.pageIndex !== 'number' || !Number.isFinite(record.pageIndex)) {
          throw new AppError('RESULT_INVALID', '无效的页码', 400);
        }
        pageIndex = Math.floor(record.pageIndex);
        if (pageIndex < 0 || pageIndex > MAX_PAGE_INDEX) {
          throw new AppError('RESULT_INVALID', '无效的页码', 400);
        }
      }
      if (
        record.lastReadAt !== undefined
        && (typeof record.lastReadAt !== 'string' || record.lastReadAt.length > 64)
      ) {
        throw new AppError('RESULT_INVALID', '无效的阅读时间', 400);
      }
      return {
        mangaId,
        chapterNumber,
        pageIndex,
        lastReadAt: record.lastReadAt as string | undefined,
      };
    });
    const result = await mergeGuestMangaProgress(rows);
    return meJson(result);
  } catch (error) {
    return meError(error);
  }
}

export async function DELETE(req: Request) {
  try {
    assertTrustedOrigin(req);
    await deleteAllMangaProgress();
    return meJson({ ok: true });
  } catch (error) {
    return meError(error);
  }
}
