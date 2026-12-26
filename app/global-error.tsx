'use client';

export default function RootGlobalError({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <html lang="zh-CN">
      <body className="min-h-dvh flex items-center justify-center bg-[#121318] text-[#f6f4ef] p-4 font-sans antialiased">
        <div className="max-w-md w-full rounded-2xl border border-[#f6f4ef]/12 bg-[#f6f4ef]/[0.04] p-8 text-center">
          <h1 className="text-xl font-semibold mb-2">服务遇到暂时问题</h1>
          <p className="text-sm text-[#f6f4ef]/70 mb-6 leading-relaxed">
            页面加载异常，请尝试刷新重试。
          </p>
          <button
            type="button"
            onClick={() => reset()}
            className="cursor-pointer rounded-full bg-[#f6f4ef] text-[#121318] px-5 py-2 text-sm font-medium transition hover:bg-[#f6f4ef]/90 active:scale-95"
          >
            重新加载
          </button>
        </div>
      </body>
    </html>
  );
}
