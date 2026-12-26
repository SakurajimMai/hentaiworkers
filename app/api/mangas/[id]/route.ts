import { NextResponse } from 'next/server';
import { getManga, isMangaEnabled } from '@/lib/manga-client';
import { NO_STORE_HEADERS, publicApiErrorResponse } from '@/lib/server/http/api-errors';

export const dynamic = 'force-dynamic';

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    if (!(await isMangaEnabled())) {
      return NextResponse.json(
        { error: 'Manga disabled' },
        { status: 404, headers: NO_STORE_HEADERS },
      );
    }
    const { id } = await params;
    const manga = await getManga(id);
    if (!manga) {
      return NextResponse.json(
        { error: 'Not found' },
        { status: 404, headers: NO_STORE_HEADERS },
      );
    }
    return NextResponse.json(manga);
  } catch (error) {
    return publicApiErrorResponse(error, { scope: '[api/mangas/[id]]', fallback: 'Failed' });
  }
}
