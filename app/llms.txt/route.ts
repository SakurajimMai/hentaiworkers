import {
  LLMS_CACHE_CONTROL,
  loadLlmsDocumentInput,
  renderLlmsTxt,
} from '@/lib/server/seo/llms-content';

export const dynamic = 'force-dynamic';

export async function GET() {
  const input = await loadLlmsDocumentInput();
  return new Response(renderLlmsTxt(input), {
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': LLMS_CACHE_CONTROL,
    },
  });
}
