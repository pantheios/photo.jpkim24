import { NextResponse } from "next/server";

// 인메모리 슬라이딩 윈도우 기반 Rate Limiter (외부 의존성 없음, 단일 서버/Mac mini 환경 최적화).
// Cloudflare Tunnel 뒤에서 동작하므로 신뢰 헤더인 CF-Connecting-IP를 최우선으로 사용한다.

type Bucket = {
  timestamps: number[];
  windowMs: number;
};

export type RateLimitResult = {
  allowed: boolean;
  remaining: number;
  retryAfterSec: number;
};

const MAX_KEYS = 10_000;
const PRUNE_INTERVAL_MS = 60_000;

const globalStore = globalThis as unknown as {
  __rateLimitBuckets?: Map<string, Bucket>;
  __rateLimitLastPrune?: number;
};

function store(): Map<string, Bucket> {
  if (!globalStore.__rateLimitBuckets) {
    globalStore.__rateLimitBuckets = new Map();
  }
  return globalStore.__rateLimitBuckets;
}

function maybePrune(now: number): void {
  const map = store();
  const last = globalStore.__rateLimitLastPrune ?? 0;
  if (now - last < PRUNE_INTERVAL_MS && map.size < MAX_KEYS) return;
  globalStore.__rateLimitLastPrune = now;

  for (const [k, bucket] of map) {
    const cutoff = now - bucket.windowMs;
    if (bucket.timestamps.length === 0 || bucket.timestamps[bucket.timestamps.length - 1] <= cutoff) {
      map.delete(k);
    }
  }

  // 비정상 IP 분산 공격으로 메모리가 무한 증가하지 않도록 오래된 키부터 제거
  while (map.size > MAX_KEYS) {
    const oldestKey = map.keys().next().value;
    if (oldestKey === undefined) break;
    map.delete(oldestKey);
  }
}

function activeTimestamps(bucket: Bucket, windowMs: number, now: number): number[] {
  const cutoff = now - windowMs;
  if (bucket.timestamps.length === 0) return [];
  let idx = 0;
  while (idx < bucket.timestamps.length && bucket.timestamps[idx] <= cutoff) {
    idx++;
  }
  return idx === 0 ? bucket.timestamps : bucket.timestamps.slice(idx);
}

/**
 * 클라이언트 IP 추출.
 * 1순위: CF-Connecting-IP (Cloudflare Tunnel이 덮어쓰는 신뢰 헤더)
 * 2순위: X-Real-IP / X-Forwarded-For (로컬 프록시·Docker 환경 폴백)
 */
export function getClientIp(req: { headers: { get(name: string): string | null } }): string {
  const cfIp = req.headers.get("cf-connecting-ip");
  if (cfIp) {
    const clean = cfIp.trim().slice(0, 64);
    if (clean) return clean.toLowerCase();
  }

  const realIp = req.headers.get("x-real-ip");
  if (realIp) {
    const clean = realIp.trim().slice(0, 64);
    if (clean) return clean.toLowerCase();
  }

  const xff = req.headers.get("x-forwarded-for");
  if (xff) {
    const first = xff.split(",")[0]?.trim().slice(0, 64);
    if (first) return first.toLowerCase();
  }

  return "unknown";
}

/** 현재 키가 제한에 걸렸는지 조회만 한다 (카운트를 증가시키지 않음). */
export function checkRateLimit(
  key: string,
  limit: number,
  windowMs: number,
  now = Date.now(),
): RateLimitResult {
  maybePrune(now);
  const map = store();
  const bucket = map.get(key);
  if (!bucket) {
    return { allowed: true, remaining: limit, retryAfterSec: 0 };
  }

  const fresh = activeTimestamps(bucket, windowMs, now);
  if (fresh.length === 0) {
    map.delete(key);
    return { allowed: true, remaining: limit, retryAfterSec: 0 };
  }
  bucket.timestamps = fresh;

  if (fresh.length >= limit) {
    const retryAfterSec = Math.max(1, Math.ceil((fresh[0] + windowMs - now) / 1000));
    return { allowed: false, remaining: 0, retryAfterSec };
  }

  return { allowed: true, remaining: limit - fresh.length, retryAfterSec: 0 };
}

/** 실패 시도 등 1건을 기록한다. */
export function recordRateLimitHit(key: string, windowMs: number, now = Date.now()): void {
  maybePrune(now);
  const map = store();
  const existing = map.get(key);
  const fresh = existing ? activeTimestamps(existing, windowMs, now) : [];
  fresh.push(now);

  // 최근 접근 키를 뒤로 이동 (LRU)
  map.delete(key);
  map.set(key, { timestamps: fresh, windowMs });

  if (map.size > MAX_KEYS) {
    const oldestKey = map.keys().next().value;
    if (oldestKey !== undefined) map.delete(oldestKey);
  }
}

/** 제한 여부를 확인하고 허용되면 즉시 1건 소비한다. */
export function consumeRateLimit(
  key: string,
  limit: number,
  windowMs: number,
  now = Date.now(),
): RateLimitResult {
  const res = checkRateLimit(key, limit, windowMs, now);
  if (!res.allowed) return res;
  recordRateLimitHit(key, windowMs, now);
  return { allowed: true, remaining: Math.max(0, res.remaining - 1), retryAfterSec: 0 };
}

/** 성공 시 해당 키의 실패 기록을 초기화한다. */
export function resetRateLimit(key: string): void {
  store().delete(key);
}

/** 테스트 전용 전체 초기화. */
export function clearAllRateLimits(): void {
  store().clear();
}

export function formatRetryAfterKo(retryAfterSec: number): string {
  if (retryAfterSec >= 60) {
    const mins = Math.ceil(retryAfterSec / 60);
    return `${mins}분 후`;
  }
  return `${Math.max(1, retryAfterSec)}초 후`;
}

export function rateLimitJsonResponse(
  retryAfterSec: number,
  prefix = "요청이 너무 많습니다.",
): NextResponse {
  return NextResponse.json(
    { error: `${prefix} ${formatRetryAfterKo(retryAfterSec)} 다시 시도해주세요.` },
    {
      status: 429,
      headers: {
        "Retry-After": String(Math.max(1, retryAfterSec)),
        "Cache-Control": "no-store",
      },
    },
  );
}
