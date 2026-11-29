'use client';

// ──── [LACLARC::SENTRY-GLOBAL-ERROR] v2 — Serene (2026-11-29) ────
// global-error كيعوض الـ root layout عند الخطأ الكبير — لازم <html><body>
// وستايل inline حصراً (globals.css ما كيتحملش هنا → Tailwind ما يخدمش).
// التصميم = نفس الكارت الهادي (Sérénité) لي كان فـ app/not-found.tsx:
// كارت أبيض + بالييت Serene الرسمي (globals.css: --serene-*) + ثنائي اللغة.
//
// تغيير 2026-11-29 (طلب المالك):
//   · app/not-found.tsx تنحّات — الـ 404 يرجع للصفحة الافتراضية تاع Next
//     (أكثر حيادية للـ SEO: بلا "no longer available") والمنتجات المخفية
//     (total-vanish عبر /__vanished__) كيبانو كروابط ميتة عادية 404.
//   · هادا ياخذ التصميم تاعها — Sentry يبقى حي + reset + digest + رجوع للمتجر.
import { useEffect } from 'react';
import * as Sentry from '@sentry/nextjs';

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    Sentry.captureException(error);
  }, [error]);

  return (
    <html lang="en" dir="ltr">
      <body style={{ margin: 0, fontFamily: 'system-ui, sans-serif', backgroundColor: '#F4F8FB' }}>
        <main
          style={{
            minHeight: '100vh',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '1rem',
          }}
        >
          <div
            style={{
              backgroundColor: '#FFFFFF',
              border: '1px solid #E2EBF3',
              borderRadius: '16px',
              boxShadow: '0 1px 3px rgba(46, 64, 87, 0.06)',
              padding: '40px',
              maxWidth: '448px',
              width: '100%',
              textAlign: 'center',
            }}
          >
            <div
              style={{
                width: '56px',
                height: '56px',
                margin: '0 auto 16px',
                borderRadius: '14px',
                backgroundColor: '#DCE9F4',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: '24px',
              }}
            >
              🌫️
            </div>
            <h1 style={{ fontSize: '18px', fontWeight: 900, color: '#2E4057', margin: '0 0 8px' }}>
              Something went wrong
            </h1>
            <p style={{ fontSize: '14px', color: '#7A8CA0', lineHeight: 1.6, margin: '0 0 6px' }}>
              An unexpected error occurred. Everything else is still open — please try again.
            </p>
            <p
              style={{ fontSize: '12px', color: '#7A8CA0', lineHeight: 1.6, margin: '0 0 14px' }}
              dir="rtl"
              lang="ar"
            >
              وقع خطأ غير متوقع — جرّب مرة أخرى، المتجر باقي مفتوح.
            </p>
            {error?.digest ? (
              <p style={{ fontSize: '12px', color: '#7A8CA0', margin: '0 0 16px' }}>
                Error code: {error.digest}
              </p>
            ) : null}
            <div style={{ display: 'flex', gap: '10px', justifyContent: 'center', flexWrap: 'wrap' }}>
              <button
                onClick={() => reset()}
                style={{
                  backgroundColor: '#5B7EA6',
                  color: '#FFFFFF',
                  border: 'none',
                  borderRadius: '12px',
                  padding: '12px 24px',
                  fontWeight: 800,
                  fontSize: '12px',
                  textTransform: 'uppercase',
                  letterSpacing: '0.05em',
                  cursor: 'pointer',
                }}
              >
                Try again
              </button>
              <a
                href="/"
                style={{
                  backgroundColor: '#FFFFFF',
                  color: '#2E4057',
                  border: '1px solid #E2EBF3',
                  borderRadius: '12px',
                  padding: '12px 24px',
                  fontWeight: 800,
                  fontSize: '12px',
                  textTransform: 'uppercase',
                  letterSpacing: '0.05em',
                  textDecoration: 'none',
                  display: 'inline-block',
                }}
              >
                Back to the store
              </a>
            </div>
          </div>
        </main>
      </body>
    </html>
  );
}
// ──── [/LACLARC::SENTRY-GLOBAL-ERROR] ────
