import { NextRequest } from 'next/server';
import {
  assertTrustedOrigin,
  parseJsonObject,
  parsePositiveIntId,
} from '@/lib/server/http/request-guards';
import { AppError } from '@/lib/server/shared/errors';
import { deleteMangaProgress, upsertMangaProgress } from '@/lib/server/manga-progress';
import { meError, meJson } from '../../http';

export const dynamic = 'force-dynamic';

const MAX_CHAPTER_NUMBER = 100_000;
const MAX_PAGE_INDEX = 100_000;

async function parseMangaId(params: Promise<{ mangaId: string }>): Promise<number> {
  const { mangaId } = await params;
  return parsePositiveIntId(mangaId, '无效的漫画 ID');
}

export async function PUT(
  req: NextRequest,
  context: { params: Promise<{ mangaId: string }> },
) {
  try {
    assertTrustedOrigin(req);
    const mangaId = await parseMangaId(context.params);
    const body = await parseJsonObject(req);

    if (typeof body.chapterNumber !== 'number' || !Number.isFinite(body.chapterNumber)) {
      throw new AppError('RESULT_INVALID', '无效的章节', 400);
    }
    const chapterNumber = Math.floor(body.chapterNumber);
    if (chapterNumber < 1 || chapterNumber > MAX_CHAPTER_NUMBER) {
      throw new AppError('RESULT_INVALID', '无效的章节', 400);
    }

    let pageIndex = 0;
    if (body.pageIndex !== undefined && body.pageIndex !== null) {
      if (typeof body.pageIndex !== 'number' || !Number.isFinite(body.pageIndex)) {
        throw new AppError('RESULT_INVALID', '无效的页码', 400);
      }
      pageIndex = Math.floor(body.pageIndex);
      if (pageIndex < 0 || pageIndex > MAX_PAGE_INDEX) {
        throw new AppError('RESULT_INVALID', '无效的页码', 400);
      }
    }

    const row = await upsertMangaProgress(mangaId, { chapterNumber, pageIndex });
    return meJson({ data: row });
  } catch (error) {
    return meError(error);
  }
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ mangaId: string }> },
) {
  try {
    assertTrustedOrigin(req);
    const mangaId = await parseMangaId(context.params);
    await deleteMangaProgress(mangaId);
    return meJson({ ok: true });
  } catch (error) {
    return meError(error);
  }
}
