import { NextResponse } from "next/server";

export function proxy(request) {
  // Synthetic missing-content decision; only the rewrite mechanism models Salt.
  if (process.env.SALT_PROXY === "1" && request.nextUrl.pathname === "/docs/missing") {
    return NextResponse.rewrite(new URL("/_not-found", request.url), { status: 404 });
  }
  return NextResponse.next();
}

export const config = { matcher: "/((?!_next(?:/|$)).+)" };
