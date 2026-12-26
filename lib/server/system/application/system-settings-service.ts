import type { PendingRegistration, PendingRegistrationRepository } from '../ports/pending-registration-repository';
import { randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { resolveSiteUrl } from '@/lib/site-url';
import type { SecretCipher } from '../../shared/secret-cipher';
import { sha256Bytes } from '../../shared/hashing';
import { AppError } from '../../shared/errors';
import { createLogger } from '../../shared/logger';
import type { BannerAdPlacement } from '@/lib/html-ad-document';
import {
  defaultSystemSettings,
  isEmailAllowedByWhitelist,
  parseSystemSettings,
  toPublicAuthConfig,
  type AdsterraPlacement,
  type BannerAdSlot,
  type GlobalAdScript,
  type PublicAuthConfig,
  type SmartlinkSettings,
  type SystemSettings,
} from '../domain/settings';
import type {
  EmailVerificationTokenRepository,
  SystemSettingsRepository,
} from '../ports/system-settings-repository';
import {
  decryptAdsterraApiKey,
  decryptMangaPublishSecret,
  decryptSmtpPassword,
  decryptTurnstileSecret,
  encryptAdsterraApiKey,
  encryptMangaPublishSecret,
  encryptSmtpPassword,
  encryptTurnstileSecret,
} from './secret-fields';
import {
  AdsterraApiError,
  fetchAdsterraInventory,
  pickAdsterraSmartlink,
} from './adsterra';
import { assertSmtpConfigured, sendSmtpMail, sendSmtpTest } from './mailer';
import { assertTurnstileOk } from './turnstile';
import {
  isValidEmail,
  MAX_PASSWORD_LENGTH,
  normalizeEmail,
  type IdentityService,
} from '../../identity/application/identity-service';
import {
  authRateLimitSubject,
  getAuthRateLimiter,
  type AuthRateLimitAction,
  type AuthRateLimiter,
} from '../../identity/application/auth-rate-limit';
import type { UserRecord } from '../../identity/ports/user-repository';
import type { PasswordResetRepository } from '../../identity/ports/password-reset-repository';

export type SystemSettingsAdminView = Readonly<{
  registration: SystemSettings['registration'];
  smtp: Readonly<{
    enabled: boolean;
    host: string;
    port: number;
    secure: boolean;
    username: string;
    fromEmail: string;
    fromName: string;
    passwordConfigured: boolean;
  }>;
  turnstile: Readonly<{
    enabled: boolean;
    siteKey: string;
    secretConfigured: boolean;
  }>;
  trust: SystemSettings['trust'];
  player: SystemSettings['player'];
  manga: Readonly<{
    enabled: boolean;
    publishSecretConfigured: boolean;
    curatedTags: ReadonlyArray<string>;
    directImages: boolean;
  }>;
  ads: Omit<SystemSettings['ads'], 'adsterra'> & Readonly<{
    adsterra: Readonly<{
      apiKeyConfigured: boolean;
      syncedAt: string;
      placements: ReadonlyArray<AdsterraPlacement>;
    }>;
  }>;
  hero: SystemSettings['hero'];
  site: SystemSettings['site'];
}>;

export type SystemSettingsUpdateInput = Readonly<{
  registration?: Partial<SystemSettings['registration']>;
  smtp?: Partial<{
    enabled: boolean;
    host: string;
    port: number;
    secure: boolean;
    username: string;
    fromEmail: string;
    fromName: string;
    /** Plaintext password; empty/undefined keeps previous. */
    password?: string;
  }>;
  turnstile?: Partial<{
    enabled: boolean;
    siteKey: string;
    /** Plaintext secret; empty/undefined keeps previous. */
    secretKey?: string;
  }>;
  trust?: Partial<SystemSettings['trust']>;
  player?: Partial<SystemSettings['player']> & {
    preRollAd?: Partial<SystemSettings['player']['preRollAd']>;
    pauseAd?: Partial<SystemSettings['player']['pauseAd']>;
  };
  manga?: Partial<{
    enabled: boolean;
    /** Plaintext publish key; empty/undefined keeps previous. */
    publishSecret?: string;
    curatedTags: string[];
    directImages: boolean;
  }>;
  ads?: Readonly<{
    feedSlots?: SystemSettings['ads']['feedSlots'];
    reader?: Partial<SystemSettings['ads']['reader']> & {
      top?: Partial<SystemSettings['ads']['reader']['top']>;
      middle?: Partial<SystemSettings['ads']['reader']['middle']>;
      bottom?: Partial<SystemSettings['ads']['reader']['bottom']>;
    };
    banners?: Partial<Record<BannerAdPlacement, Partial<BannerAdSlot>>>;
    scripts?: {
      socialBar?: Partial<GlobalAdScript>;
      popunder?: Partial<GlobalAdScript>;
    };
    smartlink?: Partial<SmartlinkSettings>;
  }>;
  hero?: Partial<SystemSettings['hero']>;
  site?: Omit<Partial<SystemSettings['site']>, 'seo'> & { seo?: Partial<SystemSettings['site']['seo']> };
}>;

export class SystemSettingsService {
  constructor(
    private readonly repo: SystemSettingsRepository,
    private readonly tokens: EmailVerificationTokenRepository,
    private readonly cipher: SecretCipher,
    private readonly identity: IdentityService,
    private readonly options?: {
      siteUrl?: string;
      fetchImpl?: typeof fetch;
      passwordResets?: PasswordResetRepository;
      rateLimiter?: AuthRateLimiter;
      sendMail?: typeof sendSmtpMail;
      registrations?: PendingRegistrationRepository;
    },
  ) {}

  private assertNotRateLimited(
    action: AuthRateLimitAction,
    remoteIp: string | null | undefined,
    emailOrUsername: string | null | undefined,
  ): void {
    const limiter = this.options?.rateLimiter ?? getAuthRateLimiter();
    const decision = limiter.consume(action, authRateLimitSubject(remoteIp, emailOrUsername));
    if (!decision.allowed) {
      throw new AppError(
        'SOURCE_RATE_LIMITED',
        `操作过于频繁，请 ${decision.retryAfterSeconds} 秒后重试`,
        429,
        true,
        { field: 'rate_limit', retryAfterSeconds: decision.retryAfterSeconds },
      );
    }
  }

  async getSettings(): Promise<SystemSettings> {
    const stored = await this.repo.get();
    return stored ?? defaultSystemSettings();
  }

  async getAdminView(): Promise<SystemSettingsAdminView> {
    const s = await this.getSettings();
    return {
      registration: s.registration,
      smtp: {
        enabled: s.smtp.enabled,
        host: s.smtp.host,
        port: s.smtp.port,
        secure: s.smtp.secure,
        username: s.smtp.username,
        fromEmail: s.smtp.fromEmail,
        fromName: s.smtp.fromName,
        passwordConfigured: s.smtp.password != null,
      },
      turnstile: {
        enabled: s.turnstile.enabled,
        siteKey: s.turnstile.siteKey,
        secretConfigured: s.turnstile.secretKey != null,
      },
      trust: s.trust,
      player: s.player,
      manga: {
        enabled: s.manga.enabled,
        publishSecretConfigured: s.manga.publishSecret != null,
        curatedTags: s.manga.curatedTags,
        directImages: s.manga.directImages,
      },
      ads: {
        feedSlots: s.ads.feedSlots,
        reader: s.ads.reader,
        banners: s.ads.banners,
        scripts: s.ads.scripts,
        smartlink: s.ads.smartlink,
        adsterra: {
          apiKeyConfigured: s.ads.adsterra.apiKey != null,
          syncedAt: s.ads.adsterra.syncedAt,
          placements: s.ads.adsterra.placements,
        },
      },
      hero: s.hero,
      site: s.site,
    };
  }

  async getPublicAuthConfig(): Promise<PublicAuthConfig> {
    return toPublicAuthConfig(await this.getSettings());
  }

  async getPublicPlayerConfig() {
    const { toPublicPlayerConfig } = await import('../domain/settings');
    return toPublicPlayerConfig(await this.getSettings());
  }

  async getPublicSiteConfig() {
    const { toPublicSiteConfig } = await import('../domain/settings');
    return toPublicSiteConfig(await this.getSettings());
  }

  async getPublicMetaTags() {
    return (await this.getSettings()).site.metaTags;
  }

  async getPublicAdsConfig() {
    const { toPublicAdsConfig } = await import('../domain/settings');
    return toPublicAdsConfig(await this.getSettings());
  }

  async update(input: SystemSettingsUpdateInput): Promise<SystemSettingsAdminView> {
    const current = await this.getSettings();
    const next = parseSystemSettings({
      registration: {
        ...current.registration,
        ...input.registration,
        emailWhitelist: input.registration?.emailWhitelist
          ?? current.registration.emailWhitelist,
      },
      smtp: {
        ...current.smtp,
        ...omitUndefined({
          enabled: input.smtp?.enabled,
          host: input.smtp?.host,
          port: input.smtp?.port,
          secure: input.smtp?.secure,
          // Stored exactly as entered. Some providers authenticate with the full address and
          // others with the bare mailbox name; only the operator knows which, and appending a
          // domain to what they typed silently overwrote their setting on every save.
          username: input.smtp?.username?.trim(),
          fromEmail: input.smtp?.fromEmail,
          fromName: input.smtp?.fromName,
        }),
        password: mergeEncryptedSecret(
          current.smtp.password,
          input.smtp?.password,
          (plain) => encryptSmtpPassword(this.cipher, plain),
        ),
      },
      turnstile: {
        ...current.turnstile,
        ...omitUndefined({
          enabled: input.turnstile?.enabled,
          siteKey: input.turnstile?.siteKey,
        }),
        secretKey: mergeEncryptedSecret(
          current.turnstile.secretKey,
          input.turnstile?.secretKey,
          (plain) => encryptTurnstileSecret(this.cipher, plain),
        ),
      },
      trust: {
        ...current.trust,
        ...input.trust,
      },
      player: {
        ...current.player,
        ...omitUndefined({
          enableContextMenu: input.player?.enableContextMenu,
          theme: input.player?.theme,
        }),
        preRollAd: {
          ...current.player.preRollAd,
          ...input.player?.preRollAd,
        },
        pauseAd: {
          ...current.player.pauseAd,
          ...input.player?.pauseAd,
        },
      },
      manga: {
        ...current.manga,
        ...omitUndefined({
          enabled: input.manga?.enabled,
          curatedTags: input.manga?.curatedTags,
          directImages: input.manga?.directImages,
        }),
        publishSecret: mergeEncryptedSecret(
          current.manga.publishSecret,
          input.manga?.publishSecret,
          (plain) => encryptMangaPublishSecret(this.cipher, plain),
        ),
      },
      ads: {
        feedSlots: input.ads?.feedSlots ?? current.ads.feedSlots,
        reader: {
          top: {
            ...current.ads.reader.top,
            ...input.ads?.reader?.top,
          },
          middle: {
            ...current.ads.reader.middle,
            ...input.ads?.reader?.middle,
          },
          bottom: {
            ...current.ads.reader.bottom,
            ...input.ads?.reader?.bottom,
          },
        },
        banners: {
          home: { ...current.ads.banners.home, ...input.ads?.banners?.home },
          watch: { ...current.ads.banners.watch, ...input.ads?.banners?.watch },
          manga: { ...current.ads.banners.manga, ...input.ads?.banners?.manga },
        },
        scripts: {
          socialBar: {
            ...current.ads.scripts.socialBar,
            ...input.ads?.scripts?.socialBar,
          },
          popunder: {
            ...current.ads.scripts.popunder,
            ...input.ads?.scripts?.popunder,
          },
        },
        smartlink: {
          ...current.ads.smartlink,
          ...input.ads?.smartlink,
        },
        adsterra: current.ads.adsterra,
      },
      hero: {
        ...current.hero,
        ...omitUndefined({
          intervalSeconds: input.hero?.intervalSeconds,
        }),
        animeIds: input.hero?.animeIds ?? current.hero.animeIds,
        slides: input.hero?.slides ?? current.hero.slides,
      },
      site: {
        ...current.site,
        seo: { ...current.site.seo, ...omitUndefined(input.site?.seo ?? {}) },
        ...omitUndefined({
          metaTags: input.site?.metaTags,
          androidDownloadUrl: input.site?.androidDownloadUrl,
          androidDownloadLabel: input.site?.androidDownloadLabel,
          telegramUrl: input.site?.telegramUrl,
          telegramLabel: input.site?.telegramLabel,
          indexNowKey: input.site?.indexNowKey,
        }),
      },
    });

    await this.repo.save(next);
    return this.getAdminView();
  }

  async sendTestEmail(to: string): Promise<void> {
    const settings = await this.getSettings();
    const password = settings.smtp.password
      ? decryptSmtpPassword(this.cipher, settings.smtp.password)
      : null;
    const resolved = assertSmtpConfigured(settings.smtp, password);
    await sendSmtpTest(resolved, to.trim(), settings.site.seo.title || 'AnimeStream');
  }

  async syncAdsterra(
    input: { apiKey?: string } = {},
  ): Promise<{ placements: number; smartlinkUrl: string }> {
    const current = await this.getSettings();
    const encryptedKey = mergeEncryptedSecret(
      current.ads.adsterra.apiKey,
      input.apiKey,
      (plain) => encryptAdsterraApiKey(this.cipher, plain),
    );
    if (!encryptedKey) {
      throw new AppError('CONFIG_INVALID', '请先填写 Adsterra API Key', 400, false, {
        field: 'adsterraApiKey',
      });
    }

    const plainKey = decryptAdsterraApiKey(this.cipher, encryptedKey);
    let placements: AdsterraPlacement[];
    try {
      placements = await fetchAdsterraInventory(plainKey, {
        fetchImpl: this.options?.fetchImpl,
      });
    } catch (error) {
      if (error instanceof AdsterraApiError) {
        if (error.reason === 'unauthorized') {
          throw new AppError('SECRET_REVOKED', 'Adsterra API Key 无效或无权限', 401, false, {
            field: 'adsterra',
            reason: error.reason,
          });
        }
        throw new AppError('RESULT_INVALID', '无法连接 Adsterra API，请稍后重试', 502, true, {
          field: 'adsterra',
          reason: error.reason,
        });
      }
      throw error;
    }

    let siteHost = '';
    try {
      siteHost = new URL(resolveSiteUrl(this.options?.siteUrl)).hostname;
    } catch {
      siteHost = '';
    }

    const pickedSmartlink = pickAdsterraSmartlink(placements, siteHost);
    const shouldAutofillSmartlink =
      !current.ads.smartlink.url.trim() && Boolean(pickedSmartlink);

    const next = parseSystemSettings({
      ...current,
      ads: {
        ...current.ads,
        smartlink: shouldAutofillSmartlink
          ? { enabled: true, url: pickedSmartlink }
          : current.ads.smartlink,
        adsterra: {
          apiKey: encryptedKey,
          syncedAt: new Date().toISOString(),
          placements,
        },
      },
    });

    await this.repo.save(next);
    return {
      placements: placements.length,
      smartlinkUrl: next.ads.smartlink.url,
    };
  }

  /** Whether public manga pages are enabled (no secret exposed). */
  async isMangaEnabled(): Promise<boolean> {
    const settings = await this.getSettings();
    return settings.manga.enabled;
  }

  /** Public, non-secret reader switches shared by the web reader and the chapter API. */
  async getMangaReaderConfig(): Promise<Readonly<{ directImages: boolean }>> {
    const settings = await this.getSettings();
    return { directImages: settings.manga.directImages };
  }

  /**
   * Validate the shared publish key from tg-manga (or any ingest client).
   * Key is stored encrypted in system_settings via admin UI — not env.
   */
  async assertMangaPublishKey(
    provided: string | null | undefined,
    remoteIp?: string | null,
  ): Promise<void> {
    const limiter = this.options?.rateLimiter ?? getAuthRateLimiter();
    const subject = authRateLimitSubject(remoteIp, 'publish');
    const precheck = limiter.isRateLimited('manga_publish', subject);
    if (!precheck.allowed) {
      throw new AppError(
        'SOURCE_RATE_LIMITED',
        `操作过于频繁，请 ${precheck.retryAfterSeconds} 秒后重试`,
        429,
        true,
        { field: 'rate_limit', retryAfterSeconds: precheck.retryAfterSeconds },
      );
    }

    const settings = await this.getSettings();
    if (!settings.manga.enabled) {
      throw new AppError('RESULT_INVALID', '漫画发布已关闭', 403);
    }
    if (!settings.manga.publishSecret) {
      throw new AppError(
        'CONFIG_INVALID',
        '未配置漫画发布密钥：请在管理后台 → 系统设置中填写',
        503,
      );
    }
    const expected = decryptMangaPublishSecret(this.cipher, settings.manga.publishSecret);
    const got = (provided || '').trim();
    const gotDigest = sha256Bytes(got);
    const expectedDigest = sha256Bytes(expected);
    const matches = timingSafeEqual(gotDigest, expectedDigest) && got.length > 0;
    if (!matches) {
      const failure = limiter.consume('manga_publish', subject);
      if (!failure.allowed) {
        throw new AppError(
          'SOURCE_RATE_LIMITED',
          `操作过于频繁，请 ${failure.retryAfterSeconds} 秒后重试`,
          429,
          true,
          { field: 'rate_limit', retryAfterSeconds: failure.retryAfterSeconds },
        );
      }
      throw new AppError('AUTH_REQUIRED', '漫画发布密钥无效', 401);
    }
  }

  async assertTurnstileIfRequired(
    purpose: 'register' | 'login',
    token: string | null | undefined,
    remoteIp?: string | null,
  ): Promise<void> {
    const settings = await this.getSettings();
    const publicCfg = toPublicAuthConfig(settings);
    const required =
      purpose === 'register'
        ? publicCfg.turnstile.onRegister
        : publicCfg.turnstile.onLogin;
    if (!required) return;

    if (!settings.turnstile.secretKey) {
      throw new AppError('CONFIG_INVALID', 'Turnstile 密钥未配置', 500);
    }
    const secret = decryptTurnstileSecret(this.cipher, settings.turnstile.secretKey);
    await assertTurnstileOk({
      secret,
      token: token ?? '',
      remoteIp,
      fetchImpl: this.options?.fetchImpl,
    });
  }

  async assertRegistrationAllowed(email: string): Promise<void> {
    const settings = await this.getSettings();
    if (!settings.registration.open) {
      throw new AppError('RESULT_INVALID', '当前未开放注册', 403, false, {
        field: 'registration',
      });
    }
    if (!isEmailAllowedByWhitelist(email, settings.registration.emailWhitelist)) {
      // Names neither the whitelist nor its contents: who may register is the operator's
      // business, and the visitor only needs to know this address will not work.
      throw new AppError('RESULT_INVALID', '不支持使用该邮箱注册', 403, false, {
        field: 'whitelist',
      });
    }
  }

  /**
   * Start an email verification request. This must never create a user or session.
   */
  async registerPublic(input: {
    email: string;
    password: string;
    displayName?: string | null;
    turnstileToken?: string | null;
    remoteIp?: string | null;
  }): Promise<Readonly<{ email: string; needsVerification: true }>> {
    this.assertNotRateLimited('register', input.remoteIp, input.email);
    this.assertNotRateLimited('register', input.remoteIp, null);
    await this.assertRegistrationAllowed(input.email);
    await this.assertTurnstileIfRequired('register', input.turnstileToken, input.remoteIp);

    const settings = await this.getSettings();
    assertSmtpConfigured(settings.smtp, settings.smtp.password ? decryptSmtpPassword(this.cipher, settings.smtp.password) : null);
    const registration = await this.identity.prepareRegistration(input);
    await this.issueRegistrationCode(registration);
    return { email: registration.email, needsVerification: true };
  }

  private pendingRegistrations(): PendingRegistrationRepository {
    if (!this.options?.registrations) throw new AppError('CONFIG_INVALID', '注册验证存储未配置', 503);
    return this.options.registrations;
  }

  private async issueRegistrationCode(input: Pick<PendingRegistration, 'email' | 'passwordHash' | 'displayName'>): Promise<void> {
    const settings = await this.getSettings();
    const smtp = assertSmtpConfigured(settings.smtp, settings.smtp.password ? decryptSmtpPassword(this.cipher, settings.smtp.password) : null);
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const ttlMinutes = Math.min(10, settings.trust.verificationTokenTtlMinutes);
    const retryAfterSeconds = await this.pendingRegistrations().save({
      ...input,
      tokenHash: sha256Bytes(`email-code:${input.email}:${code}`),
      expiresAt: new Date(Date.now() + ttlMinutes * 60_000),
    });
    if (retryAfterSeconds > 0) {
      throw new AppError('SOURCE_RATE_LIMITED', '请等待倒计时结束后重新发送', 429, true, { retryAfterSeconds });
    }
    try {
      await (this.options?.sendMail ?? sendSmtpMail)(smtp, {
        to: input.email,
        subject: `[${settings.site.seo.title || 'AnimeStream'}] 注册邮箱验证码`,
        text: `你的注册验证码是：${code}，${ttlMinutes} 分钟内有效。验证通过后才会创建账号。请勿向他人提供验证码。`,
        html: `<p>你的注册验证码是：<strong>${code}</strong></p><p>${ttlMinutes} 分钟内有效，验证通过后才会创建账号。请勿向他人提供验证码。</p>`,
      });
    } catch (error) {
      createLogger().error('Registration verification delivery failed', { code: error instanceof AppError ? error.code : 'UNKNOWN' });
      throw new AppError('RESULT_INVALID', '验证码发送失败，请重新发送', 502, false, { field: 'verificationMail' });
    }
  }

  async loginPublic(input: {
    emailOrUsername: string;
    password: string;
    turnstileToken?: string | null;
    remoteIp?: string | null;
    skipTurnstile?: boolean;
  }): Promise<UserRecord | null> {
    const ip = input.remoteIp?.trim() || null;
    const account = input.emailOrUsername.trim().toLowerCase();
    if (ip) {
      this.assertNotRateLimited('login', ip, null);
    }
    this.assertNotRateLimited('login', null, account || null);
    if (!input.skipTurnstile) {
      await this.assertTurnstileIfRequired('login', input.turnstileToken, ip);
    }
    if (input.password.length > MAX_PASSWORD_LENGTH) {
      return null;
    }
    return this.identity.loginPublic(input.emailOrUsername, input.password);
  }

  async verificationRetryAfter(email: string): Promise<number> {
    if (!isValidEmail(normalizeEmail(email))) return 0;
    return Math.max(
      await this.pendingRegistrations().retryAfter(normalizeEmail(email)),
      (this.options?.rateLimiter ?? getAuthRateLimiter()).verificationRetryAfter(normalizeEmail(email)),
    );
  }

  async issueAndSendVerification(user: UserRecord): Promise<void> {
    const decision = (this.options?.rateLimiter ?? getAuthRateLimiter()).consumeVerificationSend(user.username);
    if (!decision.allowed) {
      throw new AppError('SOURCE_RATE_LIMITED', `请 ${decision.retryAfterSeconds} 秒后重新发送验证码`, 429, true,
        { field: 'rate_limit', retryAfterSeconds: decision.retryAfterSeconds });
    }
    const settings = await this.getSettings();
    const password = settings.smtp.password
      ? decryptSmtpPassword(this.cipher, settings.smtp.password)
      : null;
    const smtp = assertSmtpConfigured(settings.smtp, password);

    await this.tokens.deleteForUser(user.id);
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const tokenHash = sha256Bytes(`email-code:${normalizeEmail(user.username)}:${code}`);
    const ttlMinutes = Math.min(10, settings.trust.verificationTokenTtlMinutes);
    const ttlMs = ttlMinutes * 60_000;
    const expiresAt = new Date(Date.now() + ttlMs);
    await this.tokens.create({ userId: user.id, tokenHash, expiresAt });

    const siteTitle = settings.site.seo.title || 'AnimeStream';
    await (this.options?.sendMail ?? sendSmtpMail)(smtp, {
      to: user.username,
      subject: `[${siteTitle}] 注册邮箱验证码`,
      text: `你的注册验证码是：${code}，${ttlMinutes} 分钟内有效。请勿向他人提供验证码。`,
      html: `<p>你的注册验证码是：<strong>${code}</strong></p><p>${ttlMinutes} 分钟内有效，请勿向他人提供验证码。</p>`,
    });
  }

  async resendVerification(email: string, remoteIp?: string | null): Promise<void> {
    const normalized = normalizeEmail(email);
    this.assertNotRateLimited('resend_verification', null, normalized);
    this.assertNotRateLimited('resend_verification', remoteIp, null);
    if (!isValidEmail(normalized)) return;
    const registration = await this.pendingRegistrations().findByEmail(normalized);
    const user = await this.identity.getUserByUsername(normalized);
    if (!user && registration) {
      await this.issueRegistrationCode(registration);
      return;
    }
    if (!user || user.isActive || user.role !== 'user' || !await this.tokens.hasPendingForUser(user.id)) return;
    await this.issueAndSendVerification(user);
  }

  async verifyEmailCode(email: string, code: string, remoteIp?: string | null): Promise<UserRecord> {
    const normalized = normalizeEmail(email);
    this.assertNotRateLimited('verify_email', null, normalized);
    this.assertNotRateLimited('verify_email', remoteIp, null);
    if (!isValidEmail(normalized) || !/^\d{6}$/.test(code.trim())) {
      throw new AppError('RESULT_INVALID', '请输入六位邮箱验证码', 400);
    }
    const tokenHash = sha256Bytes(`email-code:${normalized}:${code.trim()}`);
    const userId = await this.pendingRegistrations().complete(tokenHash);
    if (userId !== null) {
      const user = await this.identity.getUserById(userId);
      if (!user) throw new AppError('INTERNAL_ERROR', '注册结果不可用', 500);
      return user;
    }
    // Existing inactive accounts from older deployments can still finish their verification.
    return this.consumeVerificationHash(tokenHash);
  }

  /**
   * Request password reset email. Always returns ok-shaped result to avoid account enumeration.
   */
  async requestPasswordReset(
    email: string,
    remoteIp?: string | null,
  ): Promise<{ accepted: true }> {
    const normalized = email.trim().toLowerCase();
    if (!normalized) {
      throw new AppError('RESULT_INVALID', '请输入邮箱', 400, false, { field: 'email' });
    }

    const ip = remoteIp?.trim() || null;
    if (ip) {
      this.assertNotRateLimited('password_reset', ip, null);
    }
    this.assertNotRateLimited('password_reset', null, normalized);

    const resets = this.options?.passwordResets;
    if (!resets) {
      throw new AppError('CONFIG_INVALID', '密码重置未配置', 500);
    }

    const settings = await this.getSettings();
    const user = await this.identity.getUserByUsername(normalized);

    // Enumeration-safe: only send when user exists, SMTP is enabled, and active.
    if (user && user.isActive && user.role !== 'admin') {
      try {
        const password = settings.smtp.password
          ? decryptSmtpPassword(this.cipher, settings.smtp.password)
          : null;
        // Fail before writing a token if SMTP is not usable.
        const smtp = assertSmtpConfigured(settings.smtp, password);
        await resets.deleteForUser(user.id);
        const rawToken = randomBytes(32).toString('base64url');
        const tokenHash = sha256Bytes(rawToken);
        const ttlMs = 60 * 60 * 1000;
        await resets.create({
          userId: user.id,
          tokenHash,
          expiresAt: new Date(Date.now() + ttlMs),
        });
        const base = resolveSiteUrl(this.options?.siteUrl || process.env.SITE_URL);
        const link = `${base}/reset-password?token=${encodeURIComponent(rawToken)}`;
        const siteTitle = settings.site.seo.title || 'AnimeStream';
        try {
          await sendSmtpMail(smtp, {
            to: user.username,
            subject: `[${siteTitle}] 重置密码`,
            text: `请在 60 分钟内打开链接重置密码：\n\n${link}\n\n若非本人操作请忽略。`,
            html: `<p>请在 60 分钟内打开链接重置密码：</p><p><a href="${link}">${link}</a></p><p>若非本人操作请忽略。</p>`,
          });
        } catch (sendError) {
          // Do not leave a usable reset token if the mail never went out.
          await resets.deleteForUser(user.id);
          throw sendError;
        }
      } catch {
        // Enumeration-safe: still return accepted to the client.
      }
    }

    return { accepted: true };
  }

  async resetPasswordWithToken(rawToken: string, nextPassword: string): Promise<void> {
    const resets = this.options?.passwordResets;
    if (!resets) {
      throw new AppError('CONFIG_INVALID', '密码重置未配置', 500);
    }
    if (nextPassword.length < 8) {
      throw new AppError('RESULT_INVALID', '密码至少 8 位', 400, false, { field: 'password' });
    }
    if (nextPassword.length > MAX_PASSWORD_LENGTH) {
      throw new AppError('RESULT_INVALID', `密码长度不能超过 ${MAX_PASSWORD_LENGTH} 位`, 400, false, {
        field: 'password',
      });
    }
    const token = rawToken.trim();
    if (!token) {
      throw new AppError('RESULT_INVALID', '重置链接无效', 400);
    }
    // Atomic single-use consume (SELECT … FOR UPDATE + conditional mark).
    const record = await resets.consumeValidToken(sha256Bytes(token));
    if (!record) {
      throw new AppError('RESULT_INVALID', '重置链接无效、已使用或已过期', 400);
    }
    await this.identity.setPassword(record.userId, nextPassword);
    // Drop remaining outstanding reset tokens for this user (including the used row).
    await resets.deleteForUser(record.userId);
  }

  async verifyEmailToken(rawToken: string): Promise<UserRecord> {
    const token = rawToken.trim();
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) {
      throw new AppError('RESULT_INVALID', '验证链接无效', 400);
    }
    return this.consumeVerificationHash(sha256Bytes(token));
  }

  private async consumeVerificationHash(tokenHash: Uint8Array): Promise<UserRecord> {
    const record = await this.tokens.findByTokenHash(tokenHash);
    if (!record || record.usedAt) {
      throw new AppError('RESULT_INVALID', '验证链接无效或已使用', 400);
    }
    if (new Date(record.expiresAt).getTime() < Date.now()) {
      throw new AppError('RESULT_INVALID', '验证已过期，请重新发送验证码', 400);
    }

    if (!await this.tokens.consumeAndActivate(record.id)) {
      throw new AppError('RESULT_INVALID', '验证码已失效或账号无法激活', 400);
    }
    const user = await this.identity.getUserById(record.userId);
    if (!user) {
      throw new AppError('RESULT_INVALID', '用户不存在', 404);
    }
    return user;
  }
}

function omitUndefined<T extends Record<string, unknown>>(obj: T): Partial<T> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) out[k] = v;
  }
  return out as Partial<T>;
}

function mergeEncryptedSecret<T>(
  current: T | null,
  plain: string | undefined,
  encrypt: (plain: string) => T,
): T | null {
  if (plain === undefined) return current;
  const trimmed = plain.trim();
  if (!trimmed) return current;
  return encrypt(trimmed);
}
