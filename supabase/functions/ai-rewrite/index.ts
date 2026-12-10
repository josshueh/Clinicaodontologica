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

    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
    const openAiKey = Deno.env.get("OPENAI_API_KEY");
    if (!openAiKey) return json({ error: "AI service is not configured" }, 503);

    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } },
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const token = authHeader.slice("Bearer ".length);
    const { data: userData, error: userError } = await userClient.auth.getUser(token);
    if (userError || !userData.user) return json({ error: "Invalid session" }, 401);

    const body = await req.json();
    const text = typeof body?.text === "string" ? body.text.trim() : "";
    if (!text) return json({ error: "Text is required" }, 400);
    if (text.length > 2500) return json({ error: "Text is too long (maximum 2500 characters)" }, 400);

    const response = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${openAiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: "gpt-6.1-sol",
        reasoning: { effort: "low" },
        max_output_tokens: 450,
        input: [
          {
            role: "system",
            content: [{
              type: "input_text",
              text: "Eres un corrector de estilo en español para textos administrativos de odontología. Tu única tarea es mejorar ortografía, gramática, puntuación y claridad. No eres un profesional tratante ni un sistema de decisión clínica. Conserva exactamente todos los nombres de medicamentos, concentraciones, dosis, unidades, vías, frecuencias, duraciones, cantidades, advertencias y demás instrucciones clínicas. Nunca agregues, elimines, infieras, recomiendes ni cambies tratamientos o datos clínicos. Si una frase es ambigua, conserva su sentido literal sin resolverla. Devuelve únicamente el texto corregido, sin explicaciones ni recomendaciones."
            }]
          },
          { role: "user", content: [{ type: "input_text", text }] }
        ]
      }),
    });

    const result = await response.json();
    if (!response.ok) {
      return json({ error: "The AI provider could not process the request", detail: result?.error?.message || "Provider error" }, 502);
    }
    const outputText = result.output_text || (result.output || [])
      .flatMap((item: any) => item.content || [])
      .filter((part: any) => part.type === "output_text")
      .map((part: any) => part.text)
      .join("\n");
    if (!outputText?.trim()) return json({ error: "No text returned by AI" }, 502);
    return json({ text: outputText.trim() }, 200);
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
