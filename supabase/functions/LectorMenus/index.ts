// ====================================================================
// SUPABASE EDGE FUNCTION PARA TRANSCRIPCIÓN DE MENÚS (LectorMenus/index.ts)
// ====================================================================
// Transcribe imágenes de menús usando Google Gemini AI Vision y
// retorna un objeto JSON estructurado con secciones, platillos, precios y descripciones.
// ====================================================================

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";

const corsHeaders: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};

interface RequestBody {
  prompt?: string;
  message?: string;
  image?: string | { mimeType?: string; data?: string };
  image_url?: string;
  image_base64?: string;
  image_mime?: string;
}

const MAX_MODELS = 2;
const REQUEST_TIMEOUT_MS = 80_000;
const TOTAL_BUDGET_MS = 140_000;

function extractCandidateText(candidate: any): string {
  const parts = Array.isArray(candidate?.content?.parts) ? candidate.content.parts : [];
  return parts
    .filter((part: any) => part && typeof part.text === 'string' && !part.thought)
    .map((part: any) => part.text)
    .join('');
}

function parseMenuJson(rawText: string): any | null {
  const text = String(rawText || '').trim();
  if (!text) return null;

  const cleaned = text.includes('```')
    ? text.replace(/```json/gi, '').replace(/```/g, '').trim()
    : text;

  const candidates = [cleaned];
  const firstBrace = cleaned.indexOf('{');
  const lastBrace = cleaned.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    candidates.push(cleaned.slice(firstBrace, lastBrace + 1));
  }

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && Array.isArray(parsed.categories)) return parsed;
    } catch (_e) {
      // try the next shape
    }
  }
  return null;
}

// Gemini stops at maxOutputTokens in the middle of the JSON. Cut at the last complete
// object/array and close what is still open so the dishes read so far are not lost.
function repairTruncatedJson(rawText: string): string | null {
  const text = String(rawText || '');
  const start = text.indexOf('{');
  if (start < 0) return null;
  const json = text.slice(start);

  let inString = false;
  let escaped = false;
  let lastComplete = -1;

  for (let i = 0; i < json.length; i++) {
    const ch = json[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '}' || ch === ']') lastComplete = i;
  }

  if (lastComplete < 0) return null;
  const trimmed = json.slice(0, lastComplete + 1);

  const closers: string[] = [];
  inString = false;
  escaped = false;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') closers.push('}');
    else if (ch === '[') closers.push(']');
    else if (ch === '}' || ch === ']') closers.pop();
  }

  return trimmed + closers.reverse().join('');
}

async function callGemini(
  url: string,
  payload: unknown,
  timeoutMs: number
): Promise<{ ok: boolean; status: number; data: any } | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1000, timeoutMs));
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal
    });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, data };
  } catch (_e) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}


// Descubrimiento dinámico de modelos de Gemini
async function discoverAvailableGeminiModels(apiKey: string): Promise<string[]> {
  const versions = ['v1beta', 'v1'];
  const foundModels: string[] = [];

  for (const ver of versions) {
    try {
      const url = `https://generativelanguage.googleapis.com/${ver}/models?key=${apiKey}`;
      const res = await fetch(url);
      if (res.ok) {
        const data = await res.json();
        if (data && Array.isArray(data.models)) {
          for (const m of data.models) {
            if (m.supportedGenerationMethods && m.supportedGenerationMethods.includes('generateContent') && !m.name.includes("2.5") && !m.name.includes("deprecated")) {
              const nameOnly = m.name.replace(/^models\//, '');
              if (!foundModels.includes(nameOnly)) {
                foundModels.push(nameOnly);
              }
            }
          }
        }
      }
    } catch (e) {
      console.warn(`Error descubriendo modelos en versión ${ver}:`, e);
    }
  }

  if (foundModels.length === 0) {
    return ['gemini-2.0-flash', 'gemini-1.5-flash', 'gemini-1.5-pro'];
  }

  foundModels.sort((a, b) => {
    const aRank = a.includes("2.0-flash") ? 0 : a.includes("1.5-flash") ? 1 : 2;
    const bRank = b.includes("2.0-flash") ? 0 : b.includes("1.5-flash") ? 1 : 2;
    return aRank - bRank;
  });

  return foundModels;
}

serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const body: RequestBody = await req.json().catch(() => ({}));
    const {
      prompt,
      message,
      image,
      image_url,
      image_base64,
      image_mime = 'image/jpeg'
    } = body;

    const apiKey = (
      Deno.env.get('GEMINI_API_KEY') ||
      Deno.env.get('Spirit') ||
      Deno.env.get('OPENAI_API_KEY') ||
      ''
    ).trim();

    if (!apiKey) {
      return new Response(
        JSON.stringify({ error: 'No se encontró la API Key de Gemini en el servidor (GEMINI_API_KEY).' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    let rawImageData: string | undefined;
    let mimeType = image_mime || 'image/jpeg';

    if (typeof image === 'string') {
      rawImageData = image;
    } else if (image && typeof image === 'object') {
      if (image.mimeType) mimeType = image.mimeType;
      if (image.data) rawImageData = image.data;
    }

    if (!rawImageData) {
      rawImageData = image_base64 || image_url;
    }

    if (!rawImageData) {
      return new Response(
        JSON.stringify({ error: 'No se proporcionó ninguna imagen para transcribir.' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    let cleanBase64 = rawImageData;
    if (rawImageData.includes('base64,')) {
      const header = rawImageData.substring(0, rawImageData.indexOf('base64,'));
      if (header.includes(':') && header.includes(';')) {
        mimeType = header.substring(header.indexOf(':') + 1, header.indexOf(';')) || mimeType;
      }
      cleanBase64 = rawImageData.split('base64,')[1];
    }

    const candidateModels = await discoverAvailableGeminiModels(apiKey);

    const userInstruction = (prompt || message || 'Transcribe todo el menú de esta imagen de forma limpia, organizada y estructurada.').trim();

    const systemInstruction = {
      parts: [
        {
          text: `Eres un asistente experto en transcripción OCR y análisis visual de menús de restaurantes y negocios de comida.
Tu tarea es examinar con máxima atención la imagen del menú proporcionada y extraer TODO el texto transcribiéndolo exactamente como aparece pero organizándolo de forma pulcra por secciones y categorías.

REGLAS OBLIGATORIAS:
1. Responde ÚNICAMENTE un objeto JSON válido (sin markdown extra, sin triple comillas si es posible, o en un bloque \`\`\`json).
2. La estructura del JSON debe ser exactamente la siguiente:
{
  "type": "menu",
  "restaurant": {
    "name": "Nombre del restaurante si figura en la imagen, o vacío",
    "address": "Dirección si figura, o vacío",
    "phone": "Teléfono si figura, o vacío",
    "hours": "Horario si figura, o vacío"
  },
  "categories": [
    {
      "name": "Nombre de la Sección o Categoría (ej. Tacos, Bebidas, Postres, etc.)",
      "dishes": [
        {
          "name": "Nombre del platillo o ítem",
          "price": "Precio exacto transcrito (ej. $50, 50 pesos, etc.)",
          "description": "Descripción del platillo o ingredientes si figuran, o vacío",
          "variants": ["Variantes si existen"],
          "extras": ["Extras o adicionales si existen"]
        }
      ]
    }
  ]
}
3. Asegúrate de transcribir todos los platillos, precios y descripciones legibles sin omitir ningún detalle de la imagen.`
        }
      ]
    };

    const contents = [
      {
        role: 'user',
        parts: [
          {
            inlineData: {
              mimeType: mimeType,
              data: cleanBase64
            }
          },
          {
            text: userInstruction
          }
        ]
      }
    ];

    const startedAt = Date.now();
    const remainingBudget = () => TOTAL_BUDGET_MS - (Date.now() - startedAt);

    let parsedMenu: any = null;
    let truncated = false;
    let sawMaxTokens = false;
    let usedModel = '';
    let lastApiError = '';
    let lastFinishReason = '';
    let lastRaw = '';

    for (const modelName of candidateModels.slice(0, MAX_MODELS)) {
      if (remainingBudget() < 5000) break;

      const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${apiKey}`;
      let aiData: any = null;
      let jsonMode = true;

      for (let attempt = 0; attempt < 2; attempt++) {
        if (remainingBudget() < 5000) break;

        const generationConfig: Record<string, unknown> = {
          temperature: 0.1,
          maxOutputTokens: 8192
        };
        if (jsonMode) generationConfig.responseMimeType = 'application/json';

        const result = await callGemini(
          geminiUrl,
          { systemInstruction, contents, generationConfig },
          Math.min(REQUEST_TIMEOUT_MS, remainingBudget())
        );

        if (!result) {
          lastApiError = `[${modelName}] sin respuesta (tiempo de espera agotado o error de red)`;
          break;
        }

        if (result.ok && Array.isArray(result.data?.candidates) && result.data.candidates.length > 0) {
          aiData = result.data;
          break;
        }

        const apiMessage = result.data?.error?.message || `HTTP ${result.status}`;
        // Older models reject responseMimeType; retry the same model without JSON mode.
        if (result.status === 400 && jsonMode && /response|mime|schema/i.test(apiMessage)) {
          jsonMode = false;
          continue;
        }
        lastApiError = `[${modelName}] ${apiMessage}`;
        break;
      }

      if (!aiData) continue;

      const candidate = aiData.candidates?.[0];
      const finishReason = String(candidate?.finishReason || '');
      const blockReason = aiData.promptFeedback?.blockReason;
      const rawText = extractCandidateText(candidate);

      if (!rawText) {
        lastApiError = `[${modelName}] respuesta vacía${finishReason ? ` (finishReason: ${finishReason})` : ''}${blockReason ? ` (bloqueo: ${blockReason})` : ''}`;
        continue;
      }

      parsedMenu = parseMenuJson(rawText);
      if (parsedMenu) {
        usedModel = modelName;
        break;
      }

      if (finishReason === 'MAX_TOKENS') {
        sawMaxTokens = true;
        const repaired = repairTruncatedJson(rawText);
        if (repaired) {
          try {
            const recovered = JSON.parse(repaired);
            if (recovered && Array.isArray(recovered.categories) && recovered.categories.length) {
              parsedMenu = recovered;
              truncated = true;
              usedModel = modelName;
              break;
            }
          } catch (_e) {
            // fall through to the next model
          }
        }
      }

      lastFinishReason = finishReason;
      lastRaw = rawText.slice(0, 1200);
      lastApiError = `[${modelName}] respuesta no interpretable${finishReason ? ` (finishReason: ${finishReason})` : ''}`;
    }

    if (!parsedMenu) {
      const hint = sawMaxTokens
        ? ' La respuesta quedó incompleta porque el menú es muy grande; divide la imagen en partes más pequeñas.'
        : ' Intenta de nuevo o divide el menú en imágenes más pequeñas.';
      return new Response(
        JSON.stringify({
          error: `Gemini devolvió una respuesta que no se pudo interpretar como JSON.${hint}`,
          details: lastApiError || 'Sin respuesta.',
          finishReason: lastFinishReason || undefined,
          raw: lastRaw || undefined
        }),
        { status: 502, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    return new Response(
      JSON.stringify({
        success: true,
        reply: truncated ? 'Menú transcrito parcialmente.' : 'Menú transcrito con éxito.',
        menu: parsedMenu,
        truncated,
        model: usedModel || undefined,
        ...parsedMenu
      }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );


  } catch (error: any) {
    return new Response(
      JSON.stringify({ error: 'Error interno en LectorMenus: ' + error.message }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});
