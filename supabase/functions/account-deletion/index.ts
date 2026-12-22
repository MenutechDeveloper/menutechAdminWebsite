// Supabase Edge Function: account-deletion
// Permanently deletes a Menutech account on behalf of an ADMIN or SUPERADMIN.
//
// Called from adminCustomer.html -> ELIMINAR. It validates the caller, purges the
// restaurant content, deletes the Supabase Auth user and finally removes the
// profile row. Order and billing records stay anonymized (see account-deletion.html).
//
// Requires docs/add_account_deletion.sql to be applied first.
// Deploy with JWT verification ON (the default):
//   supabase functions deploy account-deletion

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.38.4";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  if (req.method !== "POST") {
    return jsonResponse({ error: "Method not allowed" }, 405);
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY") || "";
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
    const authHeader = req.headers.get("Authorization") || "";

    if (!supabaseUrl || !anonKey || !serviceRoleKey) {
      return jsonResponse({ error: "Supabase environment variables are missing" }, 500);
    }

    if (!authHeader.toLowerCase().startsWith("bearer ")) {
      return jsonResponse({ error: "Missing Authorization header" }, 401);
    }

    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } },
      auth: { persistSession: false },
    });

    const { data: { user }, error: userError } = await userClient.auth.getUser();
    if (userError || !user) {
      return jsonResponse({ error: "Not authenticated" }, 401);
    }

    const admin = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false },
    });

    const { data: caller, error: callerError } = await admin
      .from("profiles")
      .select("role")
      .eq("id", user.id)
      .maybeSingle();

    if (callerError) {
      return jsonResponse({ error: callerError.message }, 500);
    }

    const callerRole = String(caller?.role || "").trim().toUpperCase();
    if (!["ADMIN", "SUPERADMIN"].includes(callerRole)) {
      return jsonResponse({ error: "Only ADMIN or SUPERADMIN can delete accounts" }, 403);
    }

    let payload: Record<string, unknown> = {};
    try {
      payload = await req.json();
    } catch {
      return jsonResponse({ error: "Invalid JSON body" }, 400);
    }

    const targetUserId = String(payload.target_user_id || "").trim();
    if (!UUID_RE.test(targetUserId)) {
      return jsonResponse({ error: "target_user_id must be a UUID" }, 400);
    }

    if (targetUserId === user.id) {
      return jsonResponse({ error: "You cannot delete your own account" }, 400);
    }

    const { data: target, error: targetError } = await admin
      .from("profiles")
      .select("id, username, role")
      .eq("id", targetUserId)
      .maybeSingle();

    if (targetError) {
      return jsonResponse({ error: targetError.message }, 500);
    }

    if (!target) {
      return jsonResponse({ error: "User not found" }, 404);
    }

    const targetRole = String(target.role || "").trim().toUpperCase();
    if (targetRole === "SUPERADMIN" && callerRole !== "SUPERADMIN") {
      return jsonResponse({ error: "Only a SUPERADMIN can delete another SUPERADMIN" }, 403);
    }

    // 1. Content that references auth.users must go before the user is deleted.
    const { data: purged, error: purgeError } = await admin.rpc("mt_purge_account_content", {
      target_user_id: targetUserId,
    });

    if (purgeError) {
      return jsonResponse({ error: purgeError.message, stage: "content" }, 500);
    }

    // 2. Removes the login (email, password, sessions, identities).
    const { error: authDeleteError } = await admin.auth.admin.deleteUser(targetUserId);
    if (authDeleteError) {
      return jsonResponse({ error: authDeleteError.message, stage: "auth", purged }, 500);
    }

    // 3. The profile may already be gone through the auth cascade; this covers the rest.
    const { error: profileError } = await admin.rpc("mt_purge_account_profile", {
      target_user_id: targetUserId,
    });

    if (profileError) {
      return jsonResponse({ error: profileError.message, stage: "profile", purged }, 500);
    }

    return jsonResponse({
      deleted: true,
      user_id: targetUserId,
      username: target.username || null,
      purged,
    });
  } catch (error) {
    console.error("account-deletion Edge Function error:", error);
    return jsonResponse({ error: (error as Error)?.message || "Internal server error" }, 500);
  }
});
