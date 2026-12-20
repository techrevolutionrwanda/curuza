import { NextResponse, type NextRequest } from "next/server";
import { clearSessionCookie, getStore } from "@/lib/mock-backend";
import { SESSION_COOKIE } from "@/lib/session";

export async function POST(req: NextRequest) {
  const token = req.cookies.get(SESSION_COOKIE)?.value;
  if (token) {
    getStore().sessions.delete(token);
  }
  const res = new NextResponse(null, { status: 204 });
  clearSessionCookie(req, res);
  return res;
}
