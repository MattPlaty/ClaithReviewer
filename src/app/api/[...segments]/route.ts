import { handleApplicationRequest } from "../../../server/runtime.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = handleApplicationRequest;
export const POST = handleApplicationRequest;
export const PATCH = handleApplicationRequest;
