import type { NextConfig } from "next";

const isDev = process.env.NODE_ENV === "development";

const contentSecurityPolicy = [
  "default-src 'self'",
  // Next.js App Router 하이드레이션 인라인 스크립트 허용; dev 모드에서만 React 디버깅용 unsafe-eval 허용
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
  // Tailwind 및 업로드 진행률/아바타 인라인 style 속성 허용
  "style-src 'self' 'unsafe-inline'",
  // /media/*, 업로드 미리보기(blob:), data URI 허용
  "img-src 'self' blob: data:",
  // 동영상 재생(/media/*) 및 업로드 미리보기(blob:) 허용
  "media-src 'self' blob:",
  "font-src 'self'",
  "connect-src 'self'",
  // PWA 서비스 워커(/sw.js) 및 매니페스트 허용
  "worker-src 'self'",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  ...(isDev ? [] : ["upgrade-insecure-requests"]),
].join("; ");

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), interest-cohort=(), browsing-topics=(), payment=(), usb=()",
  },
  { key: "Content-Security-Policy", value: contentSecurityPolicy },
  ...(isDev
    ? []
    : [
        {
          key: "Strict-Transport-Security",
          value: "max-age=31536000; includeSubDomains",
        },
      ]),
];

const nextConfig: NextConfig = {
  // X-Powered-By: Next.js 응답 헤더 제거
  poweredByHeader: false,
  // 이 앱은 /media/*를 직접 서빙하며 next/image를 사용하지 않으므로 /_next/image 최적화 API 비활성화
  images: {
    unoptimized: true,
  },
  // 네이티브/Node 전용 패키지는 번들하지 않고 런타임에서 require 하도록 외부화
  serverExternalPackages: [
    "sharp",
    "exifr",
    "better-sqlite3",
    "@prisma/adapter-better-sqlite3",
  ],
  async headers() {
    return [
      {
        source: "/:path*",
        headers: securityHeaders,
      },
      {
        // 기기 등록 비밀 토큰 URL이 Referer나 캐시에 남지 않도록 제한
        source: "/device/:path*",
        headers: [
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "Cache-Control", value: "no-store" },
        ],
      },
      {
        // 인증 API 응답 캐시 금지
        source: "/api/auth/:path*",
        headers: [{ key: "Cache-Control", value: "no-store" }],
      },
    ];
  },
};

export default nextConfig;
