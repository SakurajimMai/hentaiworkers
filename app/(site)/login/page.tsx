import { ValidatedForm } from '@/components/validated-form';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { TurnstileField } from '@/components/turnstile-field';
import { getIdentityService } from '@/lib/server/identity';
import { getSystemSettingsService } from '@/lib/server/system';
import {
  buildPublicRegisterHref,
  buildVerificationHref,
  normalizePublicNext,
} from '@/lib/server/shared/auth-navigation';
import { actionPublicLogin } from '../auth/actions';

import type { Metadata } from 'next';
import { noIndexMetadata } from '@/lib/seo';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: '登录',
  ...noIndexMetadata,
};

const ERRORS: Record<string, string> = {
  '1': '邮箱或密码不正确，请重试。',
  verify: '账号未完成邮箱验证，请输入邮件中的 6 位验证码完成验证。',
  turnstile: '人机验证失败，请重试。',
  rate: '尝试次数过多，请稍后再试。',
};

type AuthSearchValue = string | readonly string[] | undefined;

function firstValue(value: AuthSearchValue): string | undefined {
  return typeof value === 'string' ? value : value?.[0];
}

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: AuthSearchValue; next?: AuthSearchValue; ok?: AuthSearchValue }>;
}) {
  const sp = await searchParams;
  const error = firstValue(sp.error);
  const ok = firstValue(sp.ok);
  const next = normalizePublicNext(sp.next, '/favorites');
  const user = await getIdentityService().getCurrentUser();
  if (user) {
    const fallback = user.role === 'admin' ? '/' : '/favorites';
    redirect(normalizePublicNext(sp.next, fallback));
  }

  const auth = await getSystemSettingsService().getPublicAuthConfig();

  return (
    <div className="mx-auto max-w-md px-4 sm:px-6 py-12 sm:py-16">
      <div className="mb-8">
        <p className="font-meta mb-2">Account</p>
        <h1 className="section-title text-3xl sm:text-4xl text-ink">登录</h1>
        <p className="mt-2 font-ui text-sm text-soft leading-relaxed">
          使用注册邮箱或用户名登录，收藏与观看进度会同步到云端。
        </p>
      </div>

      {ok === 'verify' && (
        <div className="mb-4 notice-success !text-sm">
          注册申请已提交，请输入邮箱验证码完成验证。
        </div>
      )}
      {ok === 'verified' && (
        <div className="mb-4 notice-success !text-sm">
          邮箱已验证，账号已激活，请登录。
        </div>
      )}
      {ok === 'password' && (
        <div className="mb-4 notice-success !text-sm">
          密码已更新，请使用新密码重新登录。
        </div>
      )}
      {error && (
        <div className="mb-4 notice-error !text-sm">
          <span>{ERRORS[error] ?? ERRORS['1']}</span>
          {error === 'verify' && (
            <>
              {' '}
              <Link
                href={buildVerificationHref('/verify-email', { next })}
                className="font-medium underline underline-offset-2"
              >
                前往验证邮箱
              </Link>
            </>
          )}
        </div>
      )}

      <ValidatedForm action={actionPublicLogin} className="surface-panel p-6 sm:p-7 space-y-4">
        <input type="hidden" name="next" value={next} />
        <div>
          <label className="admin-label" htmlFor="email">
            邮箱或用户名
          </label>
          <input
            id="email"
            name="email"
            type="text"
            inputMode="email"
            required
            autoComplete="username"
            className="admin-input"
            placeholder="you@example.com"
          />
        </div>
        <div>
          <div className="flex items-center justify-between gap-2 mb-1.5">
            <label className="admin-label !mb-0" htmlFor="password">
              密码
            </label>
            <Link
              href="/forgot-password"
              className="link-soft font-ui text-[12px]"
            >
              忘记密码？
            </Link>
          </div>
          <input
            id="password"
            name="password"
            type="password"
            required
            minLength={8}
            autoComplete="current-password"
            className="admin-input"
          />
        </div>
        {auth.turnstile.onLogin && auth.turnstile.siteKey ? (
          <TurnstileField siteKey={auth.turnstile.siteKey} />
        ) : null}
        <button type="submit" className="btn-ink w-full">
          登录
        </button>
      </ValidatedForm>

      <p className="mt-6 font-ui text-sm text-soft text-center">
        还没有账号？{' '}
        <Link
          href={buildPublicRegisterHref(next)}
          className="text-ink font-medium underline underline-offset-2 decoration-line hover:decoration-ink"
        >
          注册
        </Link>
      </p>
    </div>
  );
}
