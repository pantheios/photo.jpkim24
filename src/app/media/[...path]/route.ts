import { NextRequest, NextResponse } from "next/server";
import fs from "node:fs";
import path from "node:path";
import { realpath, stat } from "node:fs/promises";
import { getSessionPayload } from "@/lib/auth";
import { resolveUpload, uploadDir } from "@/lib/storage";
import { contentTypeForPath } from "@/lib/mime";

export const runtime = "nodejs";

// 미들웨어 외에 라우트 핸들러에서도 세션 인증을 이중 검증(Defense-in-Depth)한다.
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ path: string[] }> },
) {
  const session = await getSessionPayload();
  if (!session) {
    return new NextResponse("Unauthorized", { status: 401 });
  }

  const { path: parts } = await params;
  let rel: string;
  try {
    rel = parts.map(decodeURIComponent).join("/");
  } catch {
    return new NextResponse("Bad request", { status: 400 });
  }

  const full = resolveUpload(rel);
  if (!full) return new NextResponse("Bad request", { status: 400 });

  let info;
  let realFull: string;
  try {
    const [rootReal, targetReal] = await Promise.all([realpath(uploadDir()), realpath(full)]);
    if (!targetReal.startsWith(rootReal + path.sep)) {
      return new NextResponse("Bad request", { status: 400 });
    }
    realFull = targetReal;
    info = await stat(realFull);
    if (!info.isFile()) throw new Error("not a file");
  } catch {
    return new NextResponse("Not found", { status: 404 });
  }

  const type = contentTypeForPath(realFull);
  const range = req.headers.get("range");

  // 동영상 탐색(seek)을 위한 Range 요청 지원
  if (range) {
    const match = /bytes=(\d+)-(\d*)/.exec(range);
    if (match) {
      const start = Number(match[1]);
      const end = match[2] ? Number(match[2]) : info.size - 1;
      if (start >= info.size || end >= info.size || start > end) {
        return new NextResponse("Range Not Satisfiable", {
          status: 416,
          headers: { "Content-Range": `bytes */${info.size}` },
        });
      }
      const stream = fs.createReadStream(realFull, { start, end });
      return new NextResponse(stream as unknown as ReadableStream, {
        status: 206,
        headers: {
          "Content-Type": type,
          "Content-Range": `bytes ${start}-${end}/${info.size}`,
          "Accept-Ranges": "bytes",
          "Content-Length": String(end - start + 1),
          "Cache-Control": "private, max-age=31536000, immutable",
        },
      });
    }
  }

  const stream = fs.createReadStream(realFull);
  return new NextResponse(stream as unknown as ReadableStream, {
    headers: {
      "Content-Type": type,
      "Content-Length": String(info.size),
      "Accept-Ranges": "bytes",
      "Cache-Control": "private, max-age=31536000, immutable",
    },
  });
}
