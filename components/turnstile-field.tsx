'use client';

import { useSearchParams } from 'next/navigation';
import Script from 'next/script';
import { Suspense, useCallback, useEffect, useId, useRef } from 'react';

declare global {
  interface Window {
    turnstile?: {
      render: (
        el: HTMLElement,
        opts: {
          sitekey: string;
          callback?: (token: string) => void;
          'expired-callback'?: () => void;
          'error-callback'?: () => void;
          theme?: 'light' | 'dark' | 'auto';
        },
      ) => string;
      reset: (widgetId?: string) => void;
      remove: (widgetId?: string) => void;
    };
    onTurnstileLoad?: () => void;
  }
}

function resolveTurnstileTheme(): 'dark' | 'light' {
  if (typeof document === 'undefined') return 'light';
  const datasetTheme = document.documentElement.dataset.theme;
  if (datasetTheme === 'dark' || datasetTheme === 'light') return datasetTheme;
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function TurnstileSearchReset({ onReset }: { onReset: () => void }) {
  const searchKey = useSearchParams().toString();
  const previousSearchKey = useRef(searchKey);

  useEffect(() => {
    if (previousSearchKey.current === searchKey) return;
    previousSearchKey.current = searchKey;
    onReset();
  }, [onReset, searchKey]);

  return null;
}

/**
 * Cloudflare Turnstile widget. Writes token into hidden input `cf-turnstile-response`
 * (and name="turnstileToken" for our forms).
 */
export function TurnstileField({ siteKey }: { siteKey: string }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const widgetIdRef = useRef<string | null>(null);
  const reactId = useId();

  const resetWidget = useCallback(() => {
    if (inputRef.current) inputRef.current.value = '';
    if (widgetIdRef.current && window.turnstile) {
      try {
        window.turnstile.reset(widgetIdRef.current);
      } catch {
        /* ignore */
      }
    }
  }, []);

  useEffect(() => {
    if (!siteKey || !containerRef.current) return;

    const render = () => {
      if (!window.turnstile || !containerRef.current) return;
      if (inputRef.current) inputRef.current.value = '';
      if (widgetIdRef.current) {
        try {
          window.turnstile.remove(widgetIdRef.current);
        } catch {
          /* ignore */
        }
        widgetIdRef.current = null;
      }
      containerRef.current.innerHTML = '';
      widgetIdRef.current = window.turnstile.render(containerRef.current, {
        sitekey: siteKey,
        theme: resolveTurnstileTheme(),
        callback: (token) => {
          if (inputRef.current) inputRef.current.value = token;
        },
        'expired-callback': () => {
          if (inputRef.current) inputRef.current.value = '';
        },
        'error-callback': () => {
          if (inputRef.current) inputRef.current.value = '';
        },
      });
    };

    if (window.turnstile) {
      render();
    } else {
      window.onTurnstileLoad = render;
    }

    return () => {
      if (window.onTurnstileLoad === render) {
        delete window.onTurnstileLoad;
      }
      if (widgetIdRef.current && window.turnstile) {
        try {
          window.turnstile.remove(widgetIdRef.current);
        } catch {
          /* ignore */
        }
        widgetIdRef.current = null;
      }
    };
  }, [siteKey]);

  return (
    <div className="space-y-2" data-turnstile={reactId}>
      <Suspense fallback={null}>
        <TurnstileSearchReset onReset={resetWidget} />
      </Suspense>
      <Script
        src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=onTurnstileLoad"
        strategy="afterInteractive"
      />
      <input ref={inputRef} type="hidden" name="turnstileToken" defaultValue="" />
      <div ref={containerRef} className="min-h-[65px]" />
    </div>
  );
}
