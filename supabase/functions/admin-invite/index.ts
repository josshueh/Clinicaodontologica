import { createClient } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*", // Replace with your production app origin.
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader?.startsWith("Bearer ")) return json({ error: "Authentication required" }, 401);

    const url = Deno.env.get("SUPABASE_URL")!;
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!serviceKey) return json({ error: "Invite service is not configured" }, 503);

    const admin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
    const token = authHeader.slice("Bearer ".length);
    const { data: userData, error: userError } = await admin.auth.getUser(token);
    if (userError || !userData.user) return json({ error: "Invalid session" }, 401);

    const { clinic_id, email, role } = await req.json();
    if (typeof clinic_id !== "string" || typeof email !== "string" || !email.includes("@")) {
      return json({ error: "A valid clinic ID and email are required" }, 400);
    }
    if (!["dentist", "assistant", "admin"].includes(role)) return json({ error: "Invalid role" }, 400);

    const { data: membership, error: membershipError } = await admin
      .from("clinic_members")
      .select("role")
      .eq("clinic_id", clinic_id)
      .eq("user_id", userData.user.id)
      .maybeSingle();
    if (membershipError || !membership || !["owner", "admin"].includes(membership.role)) {
      return json({ error: "You do not have permission to invite members to this clinic" }, 403);
    }

    const { data: invited, error: inviteError } = await admin.auth.admin.inviteUserByEmail(email.trim());
    if (inviteError) return json({ error: inviteError.message }, 400);
    if (!invited.user) return json({ error: "Invitation could not be created" }, 502);

    const { error: addError } = await admin.from("clinic_members").insert({
      clinic_id,
      user_id: invited.user.id,
      role,
    });
    if (addError) return json({ error: addError.message }, 400);

    return json({ message: `Invitación enviada a ${email.trim()}.` }, 200);
  } catch (_error) {
    return json({ error: "Unexpected server error" }, 500);
  }
});

function json(payload: unknown, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}
