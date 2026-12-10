import { NextResponse } from "next/server";
import { getAuthContext } from "@/lib/api/auth-context";
import { requireRole } from "@/lib/api/require-role";
import { handleError, notFound } from "@/lib/api/response";
import { runAndSavePoSpecCheck } from "@/lib/purchases/spec-verifier";

export const maxDuration = 60;

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const ctx = await getAuthContext(request);
    requireRole(ctx, "manage:bills");

    const specCheck = await runAndSavePoSpecCheck(id, ctx.organizationId);
    if (specCheck === null) {
      return notFound("Checkable PDF or image attachment on purchase order");
    }

    return NextResponse.json({ specCheck });
  } catch (err) {
    return handleError(err);
  }
}
