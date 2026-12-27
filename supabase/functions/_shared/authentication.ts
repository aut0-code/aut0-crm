// Based on https://github.com/supabase/supabase/blob/master/examples/edge-functions/supabase/functions/_shared/jwt/default.ts
import * as jose from "jsr:@panva/jose@6";
import { createClient, type User } from "jsr:@supabase/supabase-js@2";
import {
  createMembershipLookup,
  respondWithPrincipal,
  type Principal,
  type PrincipalAction,
} from "./principal.ts";
import { supabaseAdmin } from "./supabaseAdmin.ts";
import { createErrorResponse } from "./utils.ts";

const SUPABASE_JWT_ISSUER =
  Deno.env.get("SB_JWT_ISSUER") ?? Deno.env.get("SUPABASE_URL") + "/auth/v1";

const SUPABASE_JWT_KEYS = jose.createRemoteJWKSet(
  new URL(Deno.env.get("SUPABASE_URL")! + "/auth/v1/.well-known/jwks.json"),
);

function getAuthToken(req: Request) {
  const authHeader = req.headers.get("authorization");
  if (!authHeader) {
    throw new Error("Missing authorization header");
  }
  const [bearer, token] = authHeader.split(" ");
  if (bearer !== "Bearer") {
    throw new Error(`Auth header is not 'Bearer {token}'`);
  }

  return token;
}

function verifySupabaseJWT(jwt: string) {
  return jose.jwtVerify(jwt, SUPABASE_JWT_KEYS, {
    issuer: SUPABASE_JWT_ISSUER,
  });
}

/**
 * Validates the Authorization header to ensure that a user is authenticated.
 */
export const AuthMiddleware = async (
  req: Request,
  next: (req: Request) => Promise<Response>,
) => {
  if (req.method === "OPTIONS") return await next(req);

  try {
    const token = getAuthToken(req);
    const isValidJWT = await verifySupabaseJWT(token);

    if (isValidJWT) return await next(req);

    return createErrorResponse(401, "Invalid authentication");
  } catch (e) {
    return createErrorResponse(401, e?.toString() || "Unauthorized");
  }
};

/**
 * Get the authenticated user using the authorization header.
 * User will be undefined for OPTIONS requests.
 */
export const UserMiddleware = async (
  req: Request,
  next: (req: Request, user?: User) => Promise<Response>,
) => {
  if (req.method === "OPTIONS") return await next(req);

  try {
    const authHeader = req.headers.get("Authorization")!;
    const localClient = createClient(
      Deno.env.get("SUPABASE_URL") ?? "",
      Deno.env.get("SB_PUBLISHABLE_KEY") ?? "",
      { global: { headers: { Authorization: authHeader } } },
    );

    const { data, error: authError } = await localClient.auth.getUser();
    if (!data?.user || authError) {
      return createErrorResponse(401, "Unauthorized");
    }

    return next(req, data.user);
  } catch (err) {
    return createErrorResponse(401, err?.toString() || "Unauthorized");
  }
};

const trustedMembershipLookup = createMembershipLookup({
  async findSale(userId) {
    const { data, error } = await supabaseAdmin
      .from("sales")
      .select("id, user_id, administrator, disabled")
      .eq("user_id", userId)
      .maybeSingle();
    if (error) throw error;
    return data;
  },
  async findAppMetadata(userId) {
    const { data, error } = await supabaseAdmin.auth.admin.getUserById(userId);
    if (error?.code === "user_not_found") return null;
    if (error) throw error;
    return data.user.id === userId ? data.user.app_metadata : null;
  },
});

export const PrincipalMiddleware =
  (action: PrincipalAction) =>
  (
    req: Request,
    user: Pick<User, "id"> | undefined,
    next: (req: Request, principal: Principal) => Promise<Response>,
  ) =>
    respondWithPrincipal(
      user ? { userId: user.id, client: "web" } : null,
      trustedMembershipLookup,
      action,
      (principal) => next(req, principal),
    );

export const respondForMcpClaims = (
  jwtClaims: Record<string, unknown> | null | undefined,
  action: PrincipalAction,
  handle: (principal: Principal) => Promise<Response>,
) =>
  respondWithPrincipal(
    typeof jwtClaims?.sub === "string"
      ? { userId: jwtClaims.sub, client: "mcp" }
      : null,
    trustedMembershipLookup,
    action,
    handle,
  );
