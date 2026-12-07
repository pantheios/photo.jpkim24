import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getSessionPayload } from "@/lib/auth";
import { hashPassword, verifyPassword } from "@/lib/password";
import {
  checkRateLimit,
  getClientIp,
  rateLimitJsonResponse,
  recordRateLimitHit,
  resetRateLimit,
} from "@/lib/rate-limit";

export const runtime = "nodejs";

const PASSWORD_CHANGE_WINDOW_MS = 15 * 60 * 1000; // 15분
const MAX_PASSWORD_FAILURES = 5;

// 본인 비밀번호 변경 (현재 비밀번호 확인 필요)
export async function POST(req: NextRequest) {
  const session = await getSessionPayload();
  if (!session) {
    return NextResponse.json({ error: "로그인이 필요합니다." }, { status: 401 });
  }

  const ip = getClientIp(req);
  const key = `pwd:${session.userId}:${ip}`;
  const check = checkRateLimit(key, MAX_PASSWORD_FAILURES, PASSWORD_CHANGE_WINDOW_MS);
  if (!check.allowed) {
    return rateLimitJsonResponse(check.retryAfterSec, "비밀번호 변경 시도가 너무 많습니다.");
  }

  const body = await req.json().catch(() => ({}));
  const currentPassword = String(body.currentPassword || "");
  const newPassword = String(body.newPassword || "");

  if (!currentPassword || !newPassword) {
    return NextResponse.json(
      { error: "현재 비밀번호와 새 비밀번호를 모두 입력해주세요." },
      { status: 400 },
    );
  }
  if (newPassword.length < 6 || newPassword.length > 128) {
    return NextResponse.json({ error: "새 비밀번호는 6~128자여야 합니다." }, { status: 400 });
  }

  const user = await prisma.user.findUnique({ where: { id: session.userId } });
  if (!user) {
    return NextResponse.json({ error: "사용자를 찾을 수 없습니다." }, { status: 404 });
  }

  const ok = await verifyPassword(currentPassword, user.passwordHash);
  if (!ok) {
    recordRateLimitHit(key, PASSWORD_CHANGE_WINDOW_MS);
    return NextResponse.json({ error: "현재 비밀번호가 올바르지 않습니다." }, { status: 400 });
  }

  resetRateLimit(key);
  await prisma.user.update({
    where: { id: user.id },
    data: { passwordHash: await hashPassword(newPassword) },
  });

  return NextResponse.json({ ok: true });
}
