import { NextRequest } from 'next/server';
import { getFavoritesService, getIdentityService } from '@/lib/server/identity';
import {
  assertTrustedOrigin,
  parseJsonObject,
  parsePositiveIntId,
} from '@/lib/server/http/request-guards';
import { listMangaFavorites, toggleMangaFavorite, isMangaFavorite } from '@/lib/server/manga-favorites';
import { AppError } from '@/lib/server/shared/errors';
import { meError, meJson } from '../http';
import { buildMobileFavoritesResponse } from './response';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    await getIdentityService().requireUser();
    const [animes, mangas] = await Promise.all([
      getFavoritesService().listMine(),
      listMangaFavorites(),
    ]);
    return meJson(buildMobileFavoritesResponse(animes, mangas));
  } catch (error) {
    return meError(error);
  }
}

export async function POST(req: NextRequest) {
  try {
    assertTrustedOrigin(req);
    const body = await parseJsonObject(req);
    const kind = body.kind === 'manga' ? 'manga' : body.kind === 'anime' ? 'anime' : null;
    if (!kind) {
      throw new AppError('RESULT_INVALID', '无效的收藏对象', 400);
    }
    const id = parsePositiveIntId(body.id, '无效的收藏对象');
    if (body.favorited !== undefined && typeof body.favorited !== 'boolean') {
      throw new AppError('RESULT_INVALID', '无效的收藏状态', 400);
    }

    let favorited: boolean;
    if (kind === 'anime') {
      if (body.favorited === true) {
        await getFavoritesService().add(id);
        favorited = true;
      } else if (body.favorited === false) {
        await getFavoritesService().remove(id);
        favorited = false;
      } else {
        favorited = (await getFavoritesService().toggle(id)).favorited;
      }
    } else if (typeof body.favorited === 'boolean') {
      await getIdentityService().requireUser();
      const current = await isMangaFavorite(id);
      if (current !== body.favorited) {
        await toggleMangaFavorite(id);
      }
      favorited = body.favorited;
    } else {
      favorited = (await toggleMangaFavorite(id)).favorited;
    }

    return meJson({ kind, id, favorited });
  } catch (error) {
    return meError(error);
  }
}
