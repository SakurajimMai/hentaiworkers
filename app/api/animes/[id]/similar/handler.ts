import { NextResponse } from 'next/server';
import type {
  AnimeSimilarItem,
  PublicAnimeService,
} from '@/lib/public-api-types';
import {
  isSensitiveInternalError,
  publicApiErrorResponse,
} from '@/lib/server/http/api-errors';

export type GetSimilarAnimesDependency = (
  id: number,
) => Promise<readonly AnimeSimilarItem[]>;
export type SimilarAnimeServiceLoader = () => Promise<
  Pick<PublicAnimeService, 'getSimilarAnimes'>
>;

export function createSimilarAnimesDependency(
  loadAnimeService: SimilarAnimeServiceLoader,
): GetSimilarAnimesDependency {
  return async (id) => {
    const animeService = await loadAnimeService();
    return animeService.getSimilarAnimes(id);
  };
}

export function createSimilarAnimesHandler(
  getSimilarAnimes: GetSimilarAnimesDependency,
) {
  return async function similarAnimesHandler(
    _req: Request,
    { params }: { params: Promise<{ id: string }> },
  ) {
    try {
      const { id: idStr } = await params;
      const id = parseInt(idStr, 10);
      if (!Number.isFinite(id)) return NextResponse.json([]);
      const rows = await getSimilarAnimes(id);
      return NextResponse.json(rows);
    } catch (e) {
      return publicApiErrorResponse(e, {
        scope: '[api/animes/similar]',
        fallback: 'Failed',
        log: isSensitiveInternalError(e),
      });
    }
  };
}
