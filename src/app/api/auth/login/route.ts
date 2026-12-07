import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { verifyPassword } from "@/lib/password";
import { setSession } from "@/lib/auth";
import {
  checkRateLimit,
  getClientIp,
  rateLimitJsonResponse,
  recordRateLimitHit,
  resetRateLimit,
} from "@/lib/rate-limit";

const LOGIN_WINDOW_MS = 15 * 60 * 1000; // 15분
const MAX_FAILURES_PER_IP_ACCOUNT = 5;
const MAX_FAILURES_PER_IP = 15;
const MAX_FAILURES_PER_ACCOUNT = 20;

// 존재하지 않는 이메일에도 동일한 bcrypt 검증 시간을 소요시켜 타이밍 기반 계정 열거 완화
const DUMMY_PASSWORD_HASH =
  "$2b$10$7EqJtq98hPqEX7fNZaFWoOhi5E2/5B5x6p3W8xK5L3V7b8mJ9q0eC";

export async function POST(req: NextRequest) {
  const ip = getClientIp(req);
  const ipKey = `login:ip:${ip}`;

  const ipCheck = checkRateLimit(ipKey, MAX_FAILURES_PER_IP, LOGIN_WINDOW_MS);
  if (!ipCheck.allowed) {
    return rateLimitJsonResponse(ipCheck.retryAfterSec, "로그인 시도가 너무 많습니다.");
  }

  const body = await req.json().catch(() => ({}));
  const email = String(body.email || "").toLowerCase().trim().slice(0, 254);
  const password = String(body.password || "");

  if (!email || !password || password.length > 128) {
    return NextResponse.json({ error: "이메일과 비밀번호를 입력해주세요." }, { status: 400 });
  }

  const pairKey = `login:pair:${ip}:${email}`;
  const acctKey = `login:acct:${email}`;

  const pairCheck = checkRateLimit(pairKey, MAX_FAILURES_PER_IP_ACCOUNT, LOGIN_WINDOW_MS);
  if (!pairCheck.allowed) {
    return rateLimitJsonResponse(pairCheck.retryAfterSec, "로그인 시도가 너무 많습니다.");
  }

  const acctCheck = checkRateLimit(acctKey, MAX_FAILURES_PER_ACCOUNT, LOGIN_WINDOW_MS);
  if (!acctCheck.allowed) {
    return rateLimitJsonResponse(acctCheck.retryAfterSec, "로그인 시도가 너무 많습니다.");
  }

  const user = await prisma.user.findUnique({ where: { email } });
  const ok = await verifyPassword(password, user ? user.passwordHash : DUMMY_PASSWORD_HASH);

  if (!user || !ok) {
    recordRateLimitHit(ipKey, LOGIN_WINDOW_MS);
    recordRateLimitHit(pairKey, LOGIN_WINDOW_MS);
    recordRateLimitHit(acctKey, LOGIN_WINDOW_MS);
    return NextResponse.json(
      { error: "이메일 또는 비밀번호가 올바르지 않습니다." },
      { status: 401 },
    );
  }

  resetRateLimit(pairKey);
  await setSession({ userId: user.id, role: user.role });
  return NextResponse.json({ ok: true });
}
