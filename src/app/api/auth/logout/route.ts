import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { clearSession } from "@/lib/auth";
import { DEVICE_COOKIE } from "@/lib/device";
import { prisma } from "@/lib/prisma";

export async function POST() {
  const store = await cookies();
  const deviceToken = store.get(DEVICE_COOKIE)?.value;

  await clearSession();
  // 직접 로그아웃하면 이 기기의 자동 로그인 쿠키와 서버 등록 토큰 모두 해제
  store.delete(DEVICE_COOKIE);
  if (deviceToken) {
    await prisma.deviceLogin.deleteMany({ where: { token: deviceToken } });
  }
  return NextResponse.json({ ok: true });
}
