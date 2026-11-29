// Supabase Edge Function: mailgun-email
// Sends "order ready" / "table ready" emails to customers through the Mailgun API.
//
// Secrets (Project Settings -> Edge Functions -> Secrets):
//   mailgunApi       (required) Mailgun Private API key ("key-..." or the newer key)
//   MAILGUN_DOMAIN   (optional) sending domain, defaults to mg.menutech.io
//   MAILGUN_REGION   (optional) "us" (default) or "eu"
//   MAILGUN_API_BASE (optional) full override, e.g. https://api.eu.mailgun.net
//   MAILGUN_FROM     (optional) full From header, e.g. "Menutech <no-reply@mg.menutech.io>"
//
// A key from an EU-region domain only works against api.eu.mailgun.net, so the
// function retries the other region on 401/403/404 instead of failing outright.

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const DEFAULT_DOMAIN = "mg.menutech.io";
const DEFAULT_BRAND_COLOR = "#ff9533";
const DEFAULT_LOGO = "https://menutech.services/assets/img/logomt.png";
const REGION_BASES: Record<string, string> = {
  us: "https://api.mailgun.net",
  eu: "https://api.eu.mailgun.net",
};
const RETRYABLE_STATUS = new Set([401, 403, 404]);

const SUPABASE_URL = (Deno.env.get("SUPABASE_URL") || "").replace(/\/+$/, "");
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

function readSecret(...names: string[]): string {
  for (const name of names) {
    const raw = Deno.env.get(name);
    if (!raw) continue;
    const value = raw
      .trim()
      .replace(/^["'`]+|["'`]+$/g, "")
      .replace(/^Bearer\s+/i, "")
      .trim();
    if (value) return value;
  }
  return "";
}

function basicAuthHeader(key: string): string | null {
  try {
    return `Basic ${btoa(`api:${key}`)}`;
  } catch {
    return null;
  }
}

function regionOf(base: string): string {
  return /eu\.mailgun\.net/i.test(base) ? "eu" : "us";
}

function isUuid(value: unknown): boolean {
  return typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

const HTML_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

function escapeHtml(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (char) => HTML_ESCAPES[char]);
}

function sanitizeDeep(value: unknown): unknown {
  if (typeof value === "string") return escapeHtml(value);
  if (Array.isArray(value)) return value.map(sanitizeDeep);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      out[key] = sanitizeDeep(val);
    }
    return out;
  }
  return value;
}

function asArray(value: unknown): any[] {
  if (Array.isArray(value)) return value;
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

function safeColor(value: unknown): string {
  const color = String(value ?? "").trim();
  return /^#[0-9a-f]{3,8}$/i.test(color) ? color : DEFAULT_BRAND_COLOR;
}

function safeUrl(value: unknown, fallback = ""): string {
  const url = String(value ?? "").trim();
  if (!url) return fallback;
  if (!/^(https?:\/\/|data:image\/)/i.test(url)) return fallback;
  return url.replace(/["'<>]/g, "");
}

function sanitizeDomain(value: unknown): string {
  const domain = String(value ?? "").trim().toLowerCase();
  return /^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain) ? domain : DEFAULT_DOMAIN;
}

function sanitizeHeader(value: string): string {
  return value.replace(/[\r\n]+/g, " ").trim();
}

async function dbSelect(table: string, query: string): Promise<any[] | null> {
  if (!SUPABASE_URL || !SERVICE_ROLE_KEY) return null;
  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/${table}?${query}`, {
      headers: {
        apikey: SERVICE_ROLE_KEY,
        Authorization: `Bearer ${SERVICE_ROLE_KEY}`,
        Accept: "application/json",
      },
    });
    if (!res.ok) {
      console.warn(`DB select ${table} failed: ${res.status} ${await res.text().catch(() => "")}`);
      return null;
    }
    const data = await res.json();
    return Array.isArray(data) ? data : data ? [data] : [];
  } catch (err) {
    console.warn(`DB select ${table} error:`, err);
    return null;
  }
}

async function dbPatch(table: string, id: string, values: Record<string, unknown>): Promise<void> {
  if (!SUPABASE_URL || !SERVICE_ROLE_KEY || !isUuid(id)) return;
  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/${table}?id=eq.${id}`, {
      method: "PATCH",
      headers: {
        apikey: SERVICE_ROLE_KEY,
        Authorization: `Bearer ${SERVICE_ROLE_KEY}`,
        "Content-Type": "application/json",
        Prefer: "return=minimal",
      },
      body: JSON.stringify(values),
    });
    if (!res.ok) {
      console.warn(`DB patch ${table} failed: ${res.status} ${await res.text().catch(() => "")}`);
    }
  } catch (err) {
    console.warn(`DB patch ${table} error:`, err);
  }
}

type Branding = { name: string; logo: string; color: string; phone: string; address: string };

function rowTime(row: any): number {
  const ts = row?.updated_at;
  return ts ? Date.parse(ts) || 0 : 0;
}

// Mirrors the merge logic in restaurantInfo.html: web templates and menus win
// over menutech_restaurants only when they were updated more recently.
async function resolveBranding(userId: string, fallback: any): Promise<Branding> {
  const brand: Branding = {
    name: String(fallback?.name || fallback?.restaurant_name || "").trim() || "Menutech",
    logo: safeUrl(fallback?.logo_url || fallback?.logo, ""),
    color: safeColor(fallback?.brand_color || fallback?.primaryColor),
    phone: String(fallback?.phone || "").trim(),
    address: String(fallback?.address || "").trim(),
  };

  if (!isUuid(userId)) {
    brand.logo = brand.logo || DEFAULT_LOGO;
    return brand;
  }

  const [restRows, webRows, menuRows, footerRows, ticketRows] = await Promise.all([
    dbSelect("menutech_restaurants", `select=*&user_id=eq.${userId}&limit=1`),
    dbSelect("menutech_web_templates", `select=*&user_id=eq.${userId}&limit=1`),
    dbSelect("menutech_menus", `select=*&user_id=eq.${userId}&limit=1`),
    dbSelect("menutech_footers", `select=*&user_id=eq.${userId}&limit=1`),
    dbSelect("menutech_tickets", `select=*&user_id=eq.${userId}&limit=1`),
  ]);

  const rest = restRows?.[0];
  const web = webRows?.[0];
  const menu = menuRows?.[0];
  const webCfg = web?.config || {};
  const menuCfg = menu?.config || {};
  const footerCfg = footerRows?.[0]?.config || {};
  const ticketCfg = ticketRows?.[0]?.config || {};

  const restTime = rowTime(rest);
  const webTime = rowTime(web);
  const menuTime = rowTime(menu);

  if (rest?.name) brand.name = String(rest.name).trim();
  if (webCfg.title && webTime > restTime) brand.name = String(webCfg.title).trim();
  if (menuCfg.restaurant_name && menuTime > restTime && menuTime >= webTime) {
    brand.name = String(menuCfg.restaurant_name).trim();
  }

  let logo = "";
  if (rest?.logo_url) logo = safeUrl(rest.logo_url, "");
  if (webCfg.logoImg && webTime > restTime) logo = safeUrl(webCfg.logoImg, logo);
  if (!logo) logo = safeUrl(footerCfg.logo, "") || safeUrl(ticketCfg.logo_url, "");
  brand.logo = logo || DEFAULT_LOGO;

  if (rest?.phone) brand.phone = String(rest.phone).trim();
  if (rest?.address) brand.address = String(rest.address).trim();
  if (webTime > restTime) {
    if (webCfg.contact?.phone) brand.phone = String(webCfg.contact.phone).trim();
    if (webCfg.contact?.address) brand.address = String(webCfg.contact.address).trim();
  }

  brand.color = safeColor(
    footerCfg.primaryColor || webCfg.primaryColor || rest?.brand_color || brand.color,
  );
  return brand;
}

serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return jsonResponse({ error: "Método no permitido." }, 405);
  }

  try {
    const payload = await req.json().catch(() => ({}));

    const mailgunKey = readSecret("mailgunApi", "MAILGUN_API_KEY", "MAILGUN_KEY");
    if (!mailgunKey) {
      return jsonResponse({
        error: "No se encontró el secret 'mailgunApi'. Configúralo en Project Settings → Edge Functions → Secrets.",
      }, 500);
    }

    const authHeader = basicAuthHeader(mailgunKey);
    if (!authHeader) {
      return jsonResponse({ error: "El secret 'mailgunApi' contiene caracteres inválidos." }, 500);
    }

    const regionPref = readSecret("MAILGUN_REGION", "mailgunRegion").toLowerCase();
    const customBase = readSecret("MAILGUN_API_BASE", "mailgunApiBase").replace(/\/+$/, "");
    const bases = customBase
      ? [customBase]
      : regionPref === "eu"
      ? [REGION_BASES.eu, REGION_BASES.us]
      : [REGION_BASES.us, REGION_BASES.eu];

    if (payload.action === "verify" || payload.action === "diagnose") {
      const results: Array<Record<string, unknown>> = [];
      for (const base of [REGION_BASES.us, REGION_BASES.eu]) {
        try {
          const res = await fetch(`${base}/v3/domains?limit=100`, {
            headers: { Authorization: authHeader },
          });
          const text = await res.text();
          let data: any = null;
          try {
            data = JSON.parse(text);
          } catch {
            // Mailgun returns plain text for some auth failures.
          }
          results.push({
            region: regionOf(base),
            status: res.status,
            ok: res.ok,
            domains: Array.isArray(data?.items) ? data.items.map((d: any) => d.name) : undefined,
            message: res.ok ? undefined : (data?.message || text.slice(0, 200)),
          });
        } catch (err) {
          results.push({ region: regionOf(base), status: 0, ok: false, message: String(err) });
        }
      }
      const ok = results.some((r) => r.ok);
      return jsonResponse({ ok, results }, ok ? 200 : 502);
    }

    const type = String(payload.type || "").trim();
    if (type !== "order" && type !== "reservation") {
      return jsonResponse({ error: "Parámetro 'type' inválido. Usa 'order' o 'reservation'." }, 400);
    }

    const domain = sanitizeDomain(
      payload.domain || readSecret("MAILGUN_DOMAIN", "mailgunDomain") || DEFAULT_DOMAIN,
    );

    const table = type === "order" ? "menutech_orders" : "menutech_reservations";
    const incomingItem = payload.item && typeof payload.item === "object" ? payload.item : {};
    const itemId = String(payload.item_id || incomingItem.id || "").trim();

    const dbRow = isUuid(itemId)
      ? (await dbSelect(table, `select=*&id=eq.${itemId}&limit=1`))?.[0] ?? null
      : null;

    if (!dbRow && Object.keys(incomingItem).length === 0) {
      return jsonResponse({ error: "Faltan parámetros: envía 'item' o un 'item_id' válido." }, 400);
    }

    if (dbRow?.email_notified_at && !payload.force) {
      return jsonResponse({
        success: true,
        skipped: true,
        reason: "already_notified",
        notified_at: dbRow.email_notified_at,
      });
    }

    // DB values win over the client payload, but never wipe it with nulls.
    const merged: Record<string, any> = { ...incomingItem };
    for (const [key, value] of Object.entries(dbRow || {})) {
      if (value !== null && value !== undefined && value !== "") merged[key] = value;
    }
    merged.items = asArray(merged.items);
    merged.preorder_items = asArray(merged.preorder_items);

    const recipientEmail = String(
      merged.customer_email || merged.email || merged.customerEmail || "",
    ).trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipientEmail)) {
      return jsonResponse({ error: "El cliente no cuenta con una dirección de correo válida." }, 400);
    }

    const ownerId = String(payload.owner_id || merged.user_id || incomingItem.user_id || "").trim();
    const brand = await resolveBranding(ownerId, payload.restaurant);

    const safeItem = sanitizeDeep(merged) as Record<string, any>;
    const restName = escapeHtml(brand.name);
    const restPhone = escapeHtml(brand.phone);
    const restAddress = escapeHtml(brand.address);
    const restLogo = safeUrl(brand.logo, "");

    const subject = sanitizeHeader(
      type === "order"
        ? `${resolveOrderFulfillment(merged).subject} - ${brand.name}`
        : `${resolveReservationState(merged).subject} - ${brand.name}`,
    );

    const htmlContent = type === "order"
      ? renderOrderEmailTemplate({
        item: safeItem,
        restName,
        restLogo,
        brandColor: brand.color,
        restPhone,
        restAddress,
      })
      : renderReservationEmailTemplate({
        item: safeItem,
        restName,
        restLogo,
        brandColor: brand.color,
        restPhone,
        restAddress,
      });

    const fromOverride = sanitizeHeader(readSecret("MAILGUN_FROM", "mailgunFrom"));
    const fromName = brand.name.replace(/[<>"\r\n]/g, " ").replace(/\s+/g, " ").trim() || "Menutech";
    const from = fromOverride || `${fromName} <no-reply@${domain}>`;

    const formData = new URLSearchParams();
    formData.append("from", from);
    formData.append("to", recipientEmail);
    formData.append("subject", subject);
    formData.append("html", htmlContent);
    formData.append("h:X-Mailgun-Variables", JSON.stringify({ type, item_id: itemId || null }));

    const attempts: Array<{ region: string; status: number; message: string }> = [];
    let lastData: any = null;
    let sent = false;

    for (const base of bases) {
      let res: Response;
      try {
        res = await fetch(`${base}/v3/${domain}/messages`, {
          method: "POST",
          headers: {
            Authorization: authHeader,
            "Content-Type": "application/x-www-form-urlencoded",
          },
          body: formData.toString(),
        });
      } catch (err) {
        attempts.push({ region: regionOf(base), status: 0, message: String(err) });
        break;
      }

      const text = await res.text();
      let parsed: any = null;
      try {
        parsed = JSON.parse(text);
      } catch {
        // Mailgun returns plain text for some errors.
      }
      const message = String(parsed?.message || text || `HTTP ${res.status}`).slice(0, 400);
      attempts.push({ region: regionOf(base), status: res.status, message });

      if (res.ok) {
        sent = true;
        lastData = parsed ?? text;
        break;
      }

      lastData = parsed ?? { message };
      if (!RETRYABLE_STATUS.has(res.status)) break;
    }

    if (!sent) {
      const last = attempts[attempts.length - 1] || { region: "us", status: 0, message: "sin respuesta" };
      console.error("Mailgun send failed:", attempts);
      const hint = last.status === 401
        ? "Mailgun rechazó la API key. Usa la Private API key del mismo dominio (Settings → API keys) y, si tu dominio está en la región EU, configura el secret MAILGUN_REGION=eu."
        : last.status === 404
        ? `El dominio '${domain}' no existe en tu cuenta de Mailgun. Configura el secret MAILGUN_DOMAIN.`
        : undefined;
      return jsonResponse({
        error: `Mailgun ${last.status} (${last.region}): ${last.message}`,
        hint,
        attempts,
        domain,
        recipient: recipientEmail,
      }, 502);
    }

    if (isUuid(itemId)) {
      await dbPatch(table, itemId, { email_notified_at: new Date().toISOString() });
    }

    return jsonResponse({
      success: true,
      message: "Correo enviado exitosamente",
      recipient: recipientEmail,
      domain,
      region: attempts[attempts.length - 1]?.region,
      data: lastData,
    });
  } catch (err: any) {
    console.error("Internal Edge Function Error:", err);
    return jsonResponse({ error: "Error interno en Edge Function: " + err.message }, 500);
  }
});

type OrderFulfillment = {
  isDelivery: boolean;
  isCompleted: boolean;
  paidOnline: boolean;
  paymentLabel: string;
  paymentTone: string;
  readyPhrase: string;
  badge: string;
  subject: string;
};

type PaymentInfo = { label: string; tone: string; paid: boolean };

function resolvePaymentInfo(item: any, fallbackLabel: string): PaymentInfo {
  const method = String(item?.payment_method || item?.paymentMethod || "").toLowerCase();
  const status = String(item?.payment_status || item?.paymentStatus || "").toLowerCase();

  if (status === "paid") {
    return { label: method === "online" ? "Paid online" : "Paid", tone: "#047857", paid: true };
  }
  if (method === "online") return { label: "Online payment pending", tone: "#b45309", paid: false };
  if (method === "restaurant") return { label: "Pay at the restaurant", tone: "#b45309", paid: false };
  return { label: fallbackLabel, tone: "#b45309", paid: false };
}

// The email is sent when the order is ready (status "finished"), so the wording
// stays short and factual and only the highlighted phrase depends on the
// fulfillment and payment chosen by the customer.
function resolveOrderFulfillment(item: any): OrderFulfillment {
  const orderType = String(item?.order_type || item?.orderType || "").toLowerCase();
  const isDelivery = orderType === "delivery";
  const status = String(item?.status || "").toLowerCase();
  const isCompleted = status === "delivered";
  const payment = resolvePaymentInfo(item, isDelivery ? "Cash on delivery" : "Pay at pickup");

  const readyPhrase = isCompleted ? "delivered" : isDelivery ? "ready for delivery" : "ready for pickup";

  return {
    isDelivery,
    isCompleted,
    paidOnline: payment.paid,
    paymentLabel: payment.label,
    paymentTone: payment.tone,
    readyPhrase,
    badge: isCompleted ? "ORDER DELIVERED" : isDelivery ? "READY FOR DELIVERY" : "READY FOR PICKUP",
    subject: isCompleted
      ? "Your order has been delivered"
      : isDelivery
      ? "Your order is ready for delivery"
      : "Your order is ready for pickup",
  };
}

type ReservationState = { mode: "attended" | "ready" | "confirmed" | "pending"; badge: string; subject: string };

function resolveReservationState(item: any): ReservationState {
  const status = String(item?.status || "").toLowerCase();
  if (status === "attended" || status === "finished") {
    return { mode: "attended", badge: "THANK YOU FOR VISITING", subject: "Thanks for visiting" };
  }
  if (status === "ready") {
    return { mode: "ready", badge: "YOUR TABLE IS READY", subject: "Your table is ready" };
  }
  if (status === "confirmed") {
    return { mode: "confirmed", badge: "RESERVATION CONFIRMED", subject: "Your reservation is confirmed" };
  }
  return { mode: "pending", badge: "RESERVATION RECEIVED", subject: "We received your reservation" };
}

const TRANSLATE_WIDGET = `
  <div id="google_translate_element" style="display:none;"></div>
  <script>
    function googleTranslateElementInit() {
      new google.translate.TranslateElement({ pageLanguage: 'en', includedLanguages: 'es', autoDisplay: false }, 'google_translate_element');
    }
    function mtTranslateToSpanish() {
      var combo = document.querySelector('#google_translate_element select.goog-te-combo');
      if (combo) {
        combo.value = 'es';
        combo.dispatchEvent(new Event('change', { bubbles: true }));
        return false;
      }
      document.cookie = 'googtrans=/en/es;path=/';
      return false;
    }
  </script>
  <script src="https://translate.google.com/translate_a/element.js?cb=googleTranslateElementInit" async></script>`;

function renderTranslateBar(options: { background: string; color: string; border: string }): string {
  return `
          <tr>
            <td class="notranslate" style="background-color: ${options.background}; padding: 10px 24px; text-align: right; border-bottom: 1px solid ${options.border}; font-family: 'Helvetica Neue', Helvetica, Arial, sans-serif;">
              <a href="https://translate.google.com/?sl=en&amp;tl=es&amp;op=translate" onclick="return mtTranslateToSpanish();" style="text-decoration: none; font-size: 12px; letter-spacing: 0.3px; color: ${options.color};">
                <img src="https://www.gstatic.com/images/branding/product/1x/translate_24dp.png" alt="Google Translate" width="16" height="16" style="vertical-align: middle; border: 0; margin-right: 6px;">
                <span style="vertical-align: middle;">Read in Spanish</span>
              </a>
            </td>
          </tr>`;
}

/**
 * Responsive HTML template for the "order ready" email.
 */
function renderOrderEmailTemplate(data: {
  item: any;
  restName: string;
  restLogo: string;
  brandColor: string;
  restPhone: string;
  restAddress: string;
}): string {
  const { item, restName, restLogo, brandColor, restPhone, restAddress } = data;
  const items = Array.isArray(item.items) ? item.items : [];
  const total = parseFloat(item.total || item.total_amount || item.totalAmount || 0).toFixed(2);
  const deliveryFee = parseFloat(item.delivery_fee || item.deliveryFee || 0);
  const subtotal = item.subtotal !== undefined && item.subtotal !== null
    ? parseFloat(item.subtotal).toFixed(2)
    : (deliveryFee > 0 ? (parseFloat(total) - deliveryFee).toFixed(2) : total);
  // `item` is the DB row after sanitizeDeep(), so its strings are already HTML-escaped.
  const zoneName = item.delivery_zone_name || item.deliveryZoneName;
  const fulfillment = resolveOrderFulfillment(item);
  const modeLabel = fulfillment.isDelivery
    ? (zoneName ? `Delivery (${zoneName})` : "Delivery")
    : "Pickup";
  const customerName = item.customer_name || item.customerName || "Customer";
  const customerPhone = item.customer_phone || item.customerPhone || "N/A";
  const customerEmail = item.customer_email || item.customerEmail || "";
  const customerNotes = item.customer_notes || item.customerNotes;
  const address = item.address || "";
  const reference = item.reference || "";
  const schedule = item.delivery_time_mode === "later"
    ? [item.delivery_date, item.delivery_time].filter(Boolean).join(" · ")
    : "";
  const shortId = String(item.id || "").slice(0, 8).toUpperCase();

  const detailRow = (label: string, value: string, valueStyle = ""): string => value
    ? `<tr>
                    <td style="padding: 7px 0; font-size: 12px; color: #718096; text-transform: uppercase; letter-spacing: 0.5px; width: 40%; vertical-align: top;">${label}</td>
                    <td style="padding: 7px 0; font-size: 14px; color: #1a202c; font-weight: 600; ${valueStyle}">${value}</td>
                  </tr>`
    : "";

  const itemsRowsHtml = items.map((it: any) => {
    const qty = it.quantity || 1;
    const price = (parseFloat(it.price || 0) * qty).toFixed(2);
    const meta = [
      it.size ? `Size: ${it.size}` : "",
      it.toppings && it.toppings.length > 0 ? `Toppings: ${it.toppings.join(", ")}` : "",
      it.instructions ? `Note: "${it.instructions}"` : "",
    ].filter(Boolean).join(" · ");

    return `
      <tr>
        <td style="padding: 12px 16px; border-bottom: 1px solid #edf2f7; font-size: 14px; color: #2d3748;">
          <strong style="color: #1a202c;">${qty}x ${it.name || "Item"}</strong>
          ${meta ? `<div style="font-size: 12px; color: #718096; margin-top: 4px;">${meta}</div>` : ""}
        </td>
        <td style="padding: 12px 16px; border-bottom: 1px solid #edf2f7; font-size: 14px; font-weight: 700; color: ${brandColor}; text-align: right; white-space: nowrap;">
          $${price}
        </td>
      </tr>
    `;
  }).join("");

  const bodyLine = fulfillment.isCompleted
    ? `Your order has been <strong style="color: #10b981;">${fulfillment.readyPhrase}</strong>. Thanks for ordering at <strong style="color: #1a202c;">${restName}</strong>.`
    : `Your order is <strong style="color: #10b981;">${fulfillment.readyPhrase}</strong>. Thanks for ordering at <strong style="color: #1a202c;">${restName}</strong>.`;

  return `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="color-scheme" content="light">
  <title>${fulfillment.subject}</title>
</head>
<body style="margin:0; padding:0; background-color:#f4f6f9; font-family:'Helvetica Neue', Helvetica, Arial, sans-serif; -webkit-font-smoothing:antialiased;">
  ${TRANSLATE_WIDGET}
  <table width="100%" border="0" cellspacing="0" cellpadding="0" style="background-color:#f4f6f9; padding: 40px 10px;">
    <tr>
      <td align="center">
        <table width="100%" border="0" cellspacing="0" cellpadding="0" style="max-width:600px; background-color:#ffffff; border-radius:16px; overflow:hidden; box-shadow: 0 10px 30px rgba(0,0,0,0.08);">

          <tr>
            <td style="background-color: ${brandColor}; height: 5px; line-height: 5px; font-size: 0;">&nbsp;</td>
          </tr>

          ${renderTranslateBar({ background: "#ffffff", color: "#4a5568", border: "#edf2f7" })}

          <!-- Header Banner -->
          <tr>
            <td style="background-color: ${brandColor}; padding: 32px 24px 26px 24px; text-align: center;">
              ${restLogo ? `<img src="${restLogo}" alt="${restName}" style="max-height: 70px; max-width: 180px; margin-bottom: 14px; border-radius: 10px; background: #ffffff; padding: 6px; display: inline-block;">` : ""}
              <h1 style="color: #ffffff; margin: 0; font-size: 24px; font-weight: 800; text-transform: uppercase; letter-spacing: 1.5px;">
                ${restName}
              </h1>
              <p style="color: #ffffff; opacity: 0.8; margin: 6px 0 0 0; font-size: 12px; text-transform: uppercase; letter-spacing: 2px;">
                Order update
              </p>
            </td>
          </tr>

          <!-- Ready Badge Banner -->
          <tr>
            <td style="background-color: #10b981; padding: 16px 24px; text-align: center;">
              <span style="color: #ffffff; font-size: 15px; font-weight: 800; letter-spacing: 1.5px; text-transform: uppercase;">
                ${fulfillment.badge}
              </span>
            </td>
          </tr>

          <!-- Content Body -->
          <tr>
            <td style="padding: 32px 28px;">
              <p style="font-size: 16px; color: #2d3748; margin-top: 0; margin-bottom: 18px; line-height: 1.6;">
                Hi <strong style="color: #1a202c;">${customerName}</strong>,
              </p>
              <p style="font-size: 15px; color: #4a5568; margin: 0 0 24px 0; line-height: 1.7;">
                ${bodyLine}
              </p>

              ${fulfillment.paidOnline ? `
                <table width="100%" border="0" cellspacing="0" cellpadding="0" style="background-color: #ecfdf5; border: 1px solid #a7f3d0; border-radius: 10px; margin-bottom: 24px;">
                  <tr>
                    <td style="padding: 12px 16px; font-size: 13px; color: #065f46; font-weight: 700;">
                      Payment received. Thank you!
                    </td>
                  </tr>
                </table>
              ` : ""}

              <!-- Order Info Card -->
              <table width="100%" border="0" cellspacing="0" cellpadding="0" style="background-color: #f8fafc; border-radius: 12px; border: 1px solid #e2e8f0; margin-bottom: 26px;">
                <tr>
                  <td style="padding: 16px 18px 6px 18px; font-size: 12px; color: #718096; text-transform: uppercase; font-weight: 700; letter-spacing: 1px;">
                    Order details
                  </td>
                </tr>
                <tr>
                  <td style="padding: 0 18px 16px 18px;">
                    <table width="100%" border="0" cellspacing="0" cellpadding="0" style="table-layout: fixed;">
                      ${detailRow("Order", shortId ? `#${shortId}` : "")}
                      ${detailRow("Mode", modeLabel)}
                      ${detailRow("Scheduled for", schedule)}
                      ${detailRow("Phone", customerPhone)}
                      ${detailRow("Email", customerEmail)}
                      ${detailRow("Payment", fulfillment.paymentLabel, `color: ${fulfillment.paymentTone};`)}
                      ${detailRow("Address", address)}
                      ${detailRow("Reference", reference)}
                      ${detailRow("Instructions", customerNotes ? `<em>"${customerNotes}"</em>` : "")}
                    </table>
                  </td>
                </tr>
              </table>

              <!-- Order Items Table -->
              <h3 style="font-size: 12px; color: #718096; margin: 0 0 12px 0; font-weight: 700; text-transform: uppercase; letter-spacing: 1px;">
                Order summary
              </h3>
              <table width="100%" border="0" cellspacing="0" cellpadding="0" style="border-collapse: collapse; margin-bottom: 26px; border: 1px solid #edf2f7; border-radius: 8px; overflow: hidden;">
                <thead>
                  <tr style="background-color: #f7fafc;">
                    <th align="left" style="padding: 10px 16px; font-size: 11px; color: #718096; text-transform: uppercase; letter-spacing: 0.5px; border-bottom: 1px solid #edf2f7;">Item</th>
                    <th align="right" style="padding: 10px 16px; font-size: 11px; color: #718096; text-transform: uppercase; letter-spacing: 0.5px; border-bottom: 1px solid #edf2f7;">Subtotal</th>
                  </tr>
                </thead>
                <tbody>
                  ${itemsRowsHtml || `<tr><td colspan="2" style="padding: 12px 16px; font-size: 14px; color: #718096;">Order details processed</td></tr>`}
                </tbody>
                <tfoot>
                  ${deliveryFee > 0 ? `
                    <tr style="background-color: #f8fafc;">
                      <td style="padding: 10px 16px; font-size: 14px; color: #718096; border-top: 1px solid #edf2f7;">Items subtotal</td>
                      <td style="padding: 10px 16px; font-size: 14px; color: #2d3748; text-align: right; border-top: 1px solid #edf2f7;">$${subtotal}</td>
                    </tr>
                    <tr style="background-color: #f8fafc;">
                      <td style="padding: 10px 16px; font-size: 14px; color: #718096;">Delivery fee ${zoneName ? `(${zoneName})` : ""}</td>
                      <td style="padding: 10px 16px; font-size: 14px; color: #2d3748; text-align: right;">$${deliveryFee.toFixed(2)}</td>
                    </tr>
                  ` : ""}
                  <tr style="background-color: #f8fafc;">
                    <td style="padding: 14px 16px; font-size: 15px; font-weight: 800; color: #1a202c; border-top: 1.5px solid #edf2f7;">Total</td>
                    <td style="padding: 14px 16px; font-size: 18px; font-weight: 800; color: ${brandColor}; text-align: right; border-top: 1.5px solid #edf2f7;">$${total}</td>
                  </tr>
                </tfoot>
              </table>

              <!-- Location / Delivery Callout -->
              <table width="100%" border="0" cellspacing="0" cellpadding="0" style="background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 12px; text-align: center; margin-bottom: 8px;">
                <tr>
                  <td style="padding: 18px;">
                    <p style="margin: 0; font-size: 11px; font-weight: 700; letter-spacing: 1.5px; text-transform: uppercase; color: #718096;">
                      ${fulfillment.isDelivery ? "Delivering to" : "Pickup at"}
                    </p>
                    <p style="margin: 6px 0 0 0; font-size: 16px; font-weight: 800; color: #1a202c;">
                      ${restName}
                    </p>
                    ${fulfillment.isDelivery && address ? `<p style="margin: 4px 0 0 0; font-size: 13px; color: #4a5568;">${address}</p>` : ""}
                    ${fulfillment.isDelivery && reference ? `<p style="margin: 2px 0 0 0; font-size: 13px; color: #718096;">Ref: ${reference}</p>` : ""}
                    ${!fulfillment.isDelivery && restAddress ? `<p style="margin: 4px 0 0 0; font-size: 13px; color: #4a5568;">${restAddress}</p>` : ""}
                    ${restPhone ? `<p style="margin: 6px 0 0 0; font-size: 13px; color: ${brandColor}; font-weight: 600;">${restPhone}</p>` : ""}
                  </td>
                </tr>
              </table>

            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="background-color: #1e293b; padding: 24px; text-align: center; color: #94a3b8; font-size: 12px; line-height: 1.6;">
              <p style="margin: 0 0 8px 0; font-weight: 700; color: #f8fafc; font-size: 13px;">${restName}</p>
              ${restAddress ? `<p style="margin: 0 0 4px 0;">${restAddress}</p>` : ""}
              ${restPhone ? `<p style="margin: 0 0 12px 0;">${restPhone}</p>` : ""}
              <p style="margin: 0; opacity: 0.6;">Powered by Menutech Platform</p>
            </td>
          </tr>

        </table>
      </td>
    </tr>
  </table>
</body>
</html>
  `;
}

/**
 * Responsive HTML template for the reservation email. Uses the same light
 * design system as the order email (brand header, green badge, detail card,
 * items table and dark footer).
 */
function renderReservationEmailTemplate(data: {
  item: any;
  restName: string;
  restLogo: string;
  brandColor: string;
  restPhone: string;
  restAddress: string;
}): string {
  const { item, restName, restLogo, brandColor, restPhone, restAddress } = data;
  const preorderItems = Array.isArray(item.preorder_items)
    ? item.preorder_items
    : (Array.isArray(item.preorderItems) ? item.preorderItems : []);
  // `item` is the DB row after sanitizeDeep(), so its strings are already HTML-escaped.
  const state = resolveReservationState(item);
  const partySize = item.party_size || item.partySize || item.guests_count || item.guestsCount || 2;
  const resDate = item.reservation_date || item.reservationDate || "TBD";
  const resTime = item.reservation_time || item.reservationTime || "TBD";
  const customerName = item.customer_name || item.customerName || "Guest";
  const customerPhone = item.customer_phone || item.customerPhone || "N/A";
  const customerEmail = item.customer_email || item.customerEmail || "";
  const comments = item.comments || "";
  const shortId = String(item.id || "").slice(0, 8).toUpperCase();
  const payment = resolvePaymentInfo(item, "Pay at the restaurant");
  const preorderTotal = preorderItems.reduce(
    (sum: number, it: any) => sum + parseFloat(it.price || 0) * (it.quantity || 1),
    0,
  );

  const detailRow = (label: string, value: string, valueStyle = ""): string => value
    ? `<tr>
                    <td style="padding: 7px 0; font-size: 12px; color: #718096; text-transform: uppercase; letter-spacing: 0.5px; width: 40%; vertical-align: top;">${label}</td>
                    <td style="padding: 7px 0; font-size: 14px; color: #1a202c; font-weight: 600; ${valueStyle}">${value}</td>
                  </tr>`
    : "";

  const preorderRowsHtml = preorderItems.map((it: any) => {
    const qty = it.quantity || 1;
    const price = (parseFloat(it.price || 0) * qty).toFixed(2);
    return `
      <tr>
        <td style="padding: 12px 16px; border-bottom: 1px solid #edf2f7; font-size: 14px; color: #2d3748;">
          <strong style="color: #1a202c;">${qty}x ${it.name || "Item"}</strong>
          ${it.instructions ? `<div style="font-size: 12px; color: #718096; margin-top: 4px;">Note: "${it.instructions}"</div>` : ""}
        </td>
        <td style="padding: 12px 16px; border-bottom: 1px solid #edf2f7; font-size: 14px; font-weight: 700; color: ${brandColor}; text-align: right; white-space: nowrap;">
          $${price}
        </td>
      </tr>
    `;
  }).join("");

  const message = state.mode === "attended"
    ? `Thanks for visiting <strong style="color: #1a202c;">${restName}</strong>. We hope to see you again.`
    : state.mode === "ready"
    ? `Your table is <strong style="color: #10b981;">ready</strong> at <strong style="color: #1a202c;">${restName}</strong>.`
    : state.mode === "confirmed"
    ? `Your reservation is <strong style="color: #10b981;">confirmed</strong> at <strong style="color: #1a202c;">${restName}</strong>.`
    : `We received your reservation at <strong style="color: #1a202c;">${restName}</strong>.`;

  return `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="color-scheme" content="light">
  <title>${state.subject}</title>
</head>
<body style="margin:0; padding:0; background-color:#f4f6f9; font-family:'Helvetica Neue', Helvetica, Arial, sans-serif; -webkit-font-smoothing:antialiased;">
  ${TRANSLATE_WIDGET}
  <table width="100%" border="0" cellspacing="0" cellpadding="0" style="background-color:#f4f6f9; padding: 40px 10px;">
    <tr>
      <td align="center">
        <table width="100%" border="0" cellspacing="0" cellpadding="0" style="max-width:600px; background-color:#ffffff; border-radius:16px; overflow:hidden; box-shadow: 0 10px 30px rgba(0,0,0,0.08);">

          <tr>
            <td style="background-color: ${brandColor}; height: 5px; line-height: 5px; font-size: 0;">&nbsp;</td>
          </tr>

          ${renderTranslateBar({ background: "#ffffff", color: "#4a5568", border: "#edf2f7" })}

          <!-- Header Banner -->
          <tr>
            <td style="background-color: ${brandColor}; padding: 32px 24px 26px 24px; text-align: center;">
              ${restLogo ? `<img src="${restLogo}" alt="${restName}" style="max-height: 70px; max-width: 180px; margin-bottom: 14px; border-radius: 10px; background: #ffffff; padding: 6px; display: inline-block;">` : ""}
              <h1 style="color: #ffffff; margin: 0; font-size: 24px; font-weight: 800; text-transform: uppercase; letter-spacing: 1.5px;">
                ${restName}
              </h1>
              <p style="color: #ffffff; opacity: 0.8; margin: 6px 0 0 0; font-size: 12px; text-transform: uppercase; letter-spacing: 2px;">
                Reservation update
              </p>
            </td>
          </tr>

          <!-- Status Badge Banner -->
          <tr>
            <td style="background-color: #10b981; padding: 16px 24px; text-align: center;">
              <span style="color: #ffffff; font-size: 15px; font-weight: 800; letter-spacing: 1.5px; text-transform: uppercase;">
                ${state.badge}
              </span>
            </td>
          </tr>

          <!-- Content Body -->
          <tr>
            <td style="padding: 32px 28px;">
              <p style="font-size: 16px; color: #2d3748; margin-top: 0; margin-bottom: 18px; line-height: 1.6;">
                Hi <strong style="color: #1a202c;">${customerName}</strong>,
              </p>
              <p style="font-size: 15px; color: #4a5568; margin: 0 0 24px 0; line-height: 1.7;">
                ${message}
              </p>

              ${payment.paid ? `
                <table width="100%" border="0" cellspacing="0" cellpadding="0" style="background-color: #ecfdf5; border: 1px solid #a7f3d0; border-radius: 10px; margin-bottom: 24px;">
                  <tr>
                    <td style="padding: 12px 16px; font-size: 13px; color: #065f46; font-weight: 700;">
                      Payment received. Thank you!
                    </td>
                  </tr>
                </table>
              ` : ""}

              <!-- Reservation Info Card -->
              <table width="100%" border="0" cellspacing="0" cellpadding="0" style="background-color: #f8fafc; border-radius: 12px; border: 1px solid #e2e8f0; margin-bottom: 26px;">
                <tr>
                  <td style="padding: 16px 18px 6px 18px; font-size: 12px; color: #718096; text-transform: uppercase; font-weight: 700; letter-spacing: 1px;">
                    Reservation details
                  </td>
                </tr>
                <tr>
                  <td style="padding: 0 18px 16px 18px;">
                    <table width="100%" border="0" cellspacing="0" cellpadding="0" style="table-layout: fixed;">
                      ${detailRow("Reservation", shortId ? `#${shortId}` : "")}
                      ${detailRow("Date", resDate)}
                      ${detailRow("Time", resTime)}
                      ${detailRow("Party size", `${partySize} guests`)}
                      ${detailRow("Phone", customerPhone)}
                      ${detailRow("Email", customerEmail)}
                      ${detailRow("Payment", payment.label, `color: ${payment.tone};`)}
                      ${detailRow("Special requests", comments ? `<em>"${comments}"</em>` : "")}
                    </table>
                  </td>
                </tr>
              </table>

              <!-- Pre-ordered items (if any) -->
              ${preorderItems.length > 0 ? `
                <h3 style="font-size: 12px; color: #718096; margin: 0 0 12px 0; font-weight: 700; text-transform: uppercase; letter-spacing: 1px;">
                  Pre-ordered items
                </h3>
                <table width="100%" border="0" cellspacing="0" cellpadding="0" style="border-collapse: collapse; margin-bottom: 26px; border: 1px solid #edf2f7; border-radius: 8px; overflow: hidden;">
                  <thead>
                    <tr style="background-color: #f7fafc;">
                      <th align="left" style="padding: 10px 16px; font-size: 11px; color: #718096; text-transform: uppercase; letter-spacing: 0.5px; border-bottom: 1px solid #edf2f7;">Item</th>
                      <th align="right" style="padding: 10px 16px; font-size: 11px; color: #718096; text-transform: uppercase; letter-spacing: 0.5px; border-bottom: 1px solid #edf2f7;">Subtotal</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${preorderRowsHtml}
                  </tbody>
                  ${preorderTotal > 0 ? `
                    <tfoot>
                      <tr style="background-color: #f8fafc;">
                        <td style="padding: 14px 16px; font-size: 15px; font-weight: 800; color: #1a202c; border-top: 1.5px solid #edf2f7;">Pre-order total</td>
                        <td style="padding: 14px 16px; font-size: 18px; font-weight: 800; color: ${brandColor}; text-align: right; border-top: 1.5px solid #edf2f7;">$${preorderTotal.toFixed(2)}</td>
                      </tr>
                    </tfoot>
                  ` : ""}
                </table>
              ` : ""}

              <!-- Restaurant Callout -->
              <table width="100%" border="0" cellspacing="0" cellpadding="0" style="background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 12px; text-align: center; margin-bottom: 8px;">
                <tr>
                  <td style="padding: 18px;">
                    <p style="margin: 0; font-size: 11px; font-weight: 700; letter-spacing: 1.5px; text-transform: uppercase; color: #718096;">
                      Your table at
                    </p>
                    <p style="margin: 6px 0 0 0; font-size: 16px; font-weight: 800; color: #1a202c;">
                      ${restName}
                    </p>
                    ${restAddress ? `<p style="margin: 4px 0 0 0; font-size: 13px; color: #4a5568;">${restAddress}</p>` : ""}
                    ${restPhone ? `<p style="margin: 6px 0 0 0; font-size: 13px; color: ${brandColor}; font-weight: 600;">${restPhone}</p>` : ""}
                    ${state.mode === "attended" ? "" : `<p style="margin: 10px 0 0 0; font-size: 12px; color: #718096; font-style: italic;">Please arrive 5 minutes before your reservation time.</p>`}
                  </td>
                </tr>
              </table>

            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="background-color: #1e293b; padding: 24px; text-align: center; color: #94a3b8; font-size: 12px; line-height: 1.6;">
              <p style="margin: 0 0 8px 0; font-weight: 700; color: #f8fafc; font-size: 13px;">${restName}</p>
              ${restAddress ? `<p style="margin: 0 0 4px 0;">${restAddress}</p>` : ""}
              ${restPhone ? `<p style="margin: 0 0 12px 0;">${restPhone}</p>` : ""}
              <p style="margin: 0; opacity: 0.6;">Powered by Menutech Platform</p>
            </td>
          </tr>

        </table>
      </td>
    </tr>
  </table>
</body>
</html>
  `;
}
