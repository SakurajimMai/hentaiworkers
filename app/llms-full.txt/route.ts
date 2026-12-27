import {
  LLMS_CACHE_CONTROL,
  loadLlmsDocumentInput,
  renderLlmsFullTxt,
} from '@/lib/server/seo/llms-content';

export const dynamic = 'force-dynamic';

export async function GET() {
  const input = await loadLlmsDocumentInput();
  return new Response(renderLlmsFullTxt(input), {
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': LLMS_CACHE_CONTROL,
    },
  });
}
