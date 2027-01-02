import { NextResponse, after } from 'next/server';
import { z } from 'zod';
import { AppError } from '@/lib/server/shared/errors';
import { logPublicApiError, NO_STORE_HEADERS } from '@/lib/server/http/api-errors';
import { parseJsonObject, resolveClientIp } from '@/lib/server/http/request-guards';
import { mangaIndexNowPaths, notifyIndexNow } from '@/lib/server/seo/notify-indexnow';
import { getSystemSettingsService } from '@/lib/server/system';
import {
  cleanMangaDisplayTitle,
  isPlaceholderMangaTitle,
} from '@/lib/manga-tags';
import {
  isHttpMangaMediaUrl,
  publishMangaChapter,
  type PublishMangaInput,
} from '@/lib/manga-service';

const httpImageUrlSchema = z
  .string()
  .trim()
  .min(1, 'imageUrl cannot be empty')
  .max(1000, 'imageUrl cannot exceed 1000 characters')
  .refine(isHttpMangaMediaUrl, 'imageUrl must be a valid HTTP(S) URL');

const optionalCoverUrlSchema = z
  .string()
  .trim()
  .max(1000, 'coverUrl cannot exceed 1000 characters')
  .refine((val) => val === '' || isHttpMangaMediaUrl(val), 'coverUrl must be a valid HTTP(S) URL')
  .nullable()
  .optional();

const optionalTagsSchema = z
  .array(z.string().trim().max(100, 'tag cannot exceed 100 characters'))
  .max(64, 'tags cannot exceed 64 entries')
  .nullable()
  .optional();

export const publishMangaBodySchema = z.object({
  title: z.string().trim().min(1, 'title is required').max(500, 'title cannot exceed 500 characters'),
  author: z.string().trim().max(255, 'author cannot exceed 255 characters').nullable().optional(),
  author_name: z.string().trim().max(255, 'author cannot exceed 255 characters').nullable().optional(),
  tags: optionalTagsSchema,
  tagNames: optionalTagsSchema,
  tag_names: optionalTagsSchema,
  chapterTitle: z.string().trim().max(500, 'chapterTitle cannot exceed 500 characters').nullable().optional(),
  chapter_title: z.string().trim().max(500, 'chapterTitle cannot exceed 500 characters').nullable().optional(),
  sourceKey: z.string().trim().max(255, 'sourceKey cannot exceed 255 characters').optional(),
  source_key: z.string().trim().max(255, 'sourceKey cannot exceed 255 characters').optional(),
  sourceChatId: z.string().trim().max(64, 'sourceChatId cannot exceed 64 characters').nullable().optional(),
  source_chat_id: z.string().trim().max(64, 'sourceChatId cannot exceed 64 characters').nullable().optional(),
  sourceChatTitle: z.string().trim().max(255, 'sourceChatTitle cannot exceed 255 characters').nullable().optional(),
  source_chat_title: z.string().trim().max(255, 'sourceChatTitle cannot exceed 255 characters').nullable().optional(),
  imageUrls: z.array(httpImageUrlSchema).min(1).max(500).optional(),
  image_urls: z.array(httpImageUrlSchema).min(1).max(500).optional(),
  coverUrl: optionalCoverUrlSchema,
  cover_url: optionalCoverUrlSchema,
  description: z.string().max(20_000, 'description cannot exceed 20000 characters').nullable().optional(),
});

export function parsePublishMangaPayload(raw: Record<string, unknown>): PublishMangaInput {
  const parsed = publishMangaBodySchema.safeParse(raw);
  if (!parsed.success) {
    throw new AppError(
      'RESULT_INVALID',
      parsed.error.issues[0]?.message ?? 'Invalid manga publish payload',
      400,
    );
  }
  const body = parsed.data;
  const sourceKey = (body.sourceKey ?? body.source_key ?? '').trim();
  const imageUrls = body.imageUrls ?? body.image_urls ?? [];
  if (!sourceKey || imageUrls.length === 0) {
    throw new AppError('RESULT_INVALID', 'title, sourceKey, and imageUrls[] are required', 400);
  }
  const cleanedTitle = cleanMangaDisplayTitle(body.title);
  if (!cleanedTitle) {
    throw new AppError('RESULT_INVALID', 'title is required', 400);
  }
  if (isPlaceholderMangaTitle(cleanedTitle, sourceKey)) {
    throw new AppError('RESULT_INVALID', 'title cannot be a sourceKey placeholder', 400);
  }
  const rawChapterTitle = (body.chapterTitle ?? body.chapter_title ?? '')?.trim() || null;
  const cleanedChapterTitle = rawChapterTitle ? cleanMangaDisplayTitle(rawChapterTitle) : '';
  const chapterTitle =
    cleanedChapterTitle && !isPlaceholderMangaTitle(cleanedChapterTitle, sourceKey)
      ? cleanedChapterTitle
      : null;
  const coverRaw = (body.coverUrl ?? body.cover_url ?? '')?.trim() || null;
  return {
    title: cleanedTitle,
    author: (body.author ?? body.author_name ?? '')?.trim() || null,
    tags: body.tags ?? body.tagNames ?? body.tag_names ?? [],
    chapterTitle,
    sourceKey,
    sourceChatId: (body.sourceChatId ?? body.source_chat_id ?? '')?.trim() || null,
    sourceChatTitle: (body.sourceChatTitle ?? body.source_chat_title ?? '')?.trim() || null,
    imageUrls,
    coverUrl: coverRaw,
    description: body.description ?? null,
  };
}

export function extractPublishKey(req: Pick<Request, 'headers'>): string | null {
  const headerKey = req.headers.get('x-manga-publish-key');
  if (headerKey?.trim()) return headerKey.trim();
  const auth = req.headers.get('authorization');
  if (auth?.toLowerCase().startsWith('bearer ')) {
    return auth.slice(7).trim();
  }
  return null;
}

export type PublishMangaRouteDependencies = Readonly<{
  assertPublishKey: (provided: string | null, remoteIp: string | null) => Promise<void>;
  publishChapter: (input: PublishMangaInput) => Promise<Awaited<ReturnType<typeof publishMangaChapter>>>;
  scheduleAfter: (callback: () => void | Promise<unknown>) => void;
  notifyIndexNowFn: (paths: string[]) => Promise<void>;
}>;

export function createMangaPublishHandler(
  deps: PublishMangaRouteDependencies = {
    assertPublishKey: (provided, remoteIp) =>
      getSystemSettingsService().assertMangaPublishKey(provided, remoteIp),
    publishChapter: publishMangaChapter,
    scheduleAfter: after,
    notifyIndexNowFn: notifyIndexNow,
  },
) {
  return async function mangaPublishHandler(req: Request) {
    try {
      const remoteIp = resolveClientIp(req.headers);
      await deps.assertPublishKey(extractPublishKey(req), remoteIp);

      const rawBody = await parseJsonObject(req, 'Invalid JSON body');
      const payload = parsePublishMangaPayload(rawBody);
      const result = await deps.publishChapter(payload);

      // Schedule lazily via callback so IndexNow HTTP I/O never starts eagerly on the request path.
      if (result.status === 'ok') {
        const mangaId = result.mangaId;
        deps.scheduleAfter(() => deps.notifyIndexNowFn(mangaIndexNowPaths(mangaId)));
      }

      return NextResponse.json(result, {
        status: result.status === 'ok' ? 201 : 200,
        headers: NO_STORE_HEADERS,
      });
    } catch (error) {
      if (error instanceof AppError) {
        return NextResponse.json(
          { error: error.message, code: error.code },
          { status: error.status || 400, headers: NO_STORE_HEADERS },
        );
      }
      logPublicApiError('[manga/publish]', error);
      return NextResponse.json(
        { error: 'Internal error' },
        { status: 500, headers: NO_STORE_HEADERS },
      );
    }
  };
}
