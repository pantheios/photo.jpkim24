import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { hashPassword } from "@/lib/password";
import { setSession } from "@/lib/auth";
import { ROLES } from "@/lib/constants";
import { consumeRateLimit, getClientIp, rateLimitJsonResponse } from "@/lib/rate-limit";

const SIGNUP_WINDOW_MS = 15 * 60 * 1000; // 15분
const MAX_SIGNUP_ATTEMPTS_PER_IP = 10;

class SignupError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function POST(req: NextRequest) {
  const ip = getClientIp(req);
  const limit = consumeRateLimit(`signup:ip:${ip}`, MAX_SIGNUP_ATTEMPTS_PER_IP, SIGNUP_WINDOW_MS);
  if (!limit.allowed) {
    return rateLimitJsonResponse(limit.retryAfterSec, "가입 시도가 너무 많습니다.");
  }

  const body = await req.json().catch(() => ({}));
  const email = String(body.email || "").toLowerCase().trim();
  const name = String(body.name || "").trim();
  const password = String(body.password || "");
  const inviteCode = String(body.inviteCode || "").trim();

  if (!email || !name || !password) {
    return NextResponse.json({ error: "이름, 이메일, 비밀번호를 모두 입력해주세요." }, { status: 400 });
  }
  if (email.length > 254 || name.length > 100) {
    return NextResponse.json({ error: "입력값이 너무 깁니다." }, { status: 400 });
  }
  if (password.length < 6 || password.length > 128) {
    return NextResponse.json({ error: "비밀번호는 6~128자여야 합니다." }, { status: 400 });
  }

  const passwordHash = await hashPassword(password);

  try {
    const result = await prisma.$transaction(async (tx) => {
      const userCount = await tx.user.count();
      const isFirstUser = userCount === 0;

      let inviteId: string | null = null;
      if (!isFirstUser) {
        if (!inviteCode) {
          throw new SignupError(400, "초대코드가 필요합니다.");
        }
        const found = await tx.invite.findUnique({ where: { code: inviteCode } });
        if (!found) {
          throw new SignupError(400, "유효하지 않은 초대코드입니다.");
        }
        if (found.usedById) {
          throw new SignupError(400, "이미 사용된 초대코드입니다.");
        }
        if (found.expiresAt && found.expiresAt < new Date()) {
          throw new SignupError(400, "만료된 초대코드입니다.");
        }
        inviteId = found.id;
      }

      const existing = await tx.user.findUnique({ where: { email } });
      if (existing) {
        throw new SignupError(409, "이미 가입된 이메일입니다.");
      }

      const user = await tx.user.create({
        data: {
          email,
          name,
          passwordHash,
          role: isFirstUser ? ROLES.ADMIN : ROLES.MEMBER,
        },
      });

      if (inviteId) {
        // 조건부 업데이트로 초대코드 동시 중복 사용(race condition) 차단
        const claimed = await tx.invite.updateMany({
          where: { id: inviteId, usedById: null },
          data: { usedById: user.id },
        });
        if (claimed.count !== 1) {
          throw new SignupError(400, "이미 사용된 초대코드입니다.");
        }
      }

      return { user, isFirstUser };
    });

    await setSession({ userId: result.user.id, role: result.user.role });
    return NextResponse.json({ ok: true, isFirstUser: result.isFirstUser });
  } catch (err) {
    if (err instanceof SignupError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    throw err;
  }
}
