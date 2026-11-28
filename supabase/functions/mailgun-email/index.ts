// Supabase Edge Function: mailgun-email
// Sends "order ready" / "table ready" emails to customers through the Mailgun API.
//
// Secrets (Project Settings -> Edge Functions -> Secrets):
//   mailgunApi       (required) Mailgun Private API key ("key-..." or the newer key)
//   MAILGUN_DOMAIN   (optional) sending domain, defaults to mg.menutech.io
//   MAILGUN_REGION   (optional) "us" (default) or "eu"
//   MAILGUN_API_BASE (optional) full override, e.g. https://api.eu.mailgun.net
//   MAILGUN_FROM     (optional) full From header, e.g. "Menutech <no-reply@mg.menutech.io>"
//   MAILGUN_VIEW_SECRET (optional) signs the language switch links, defaults to the service role key
//
// A key from an EU-region domain only works against api.eu.mailgun.net, so the
// function retries the other region on 401/403/404 instead of failing outright.
//
// The email body is a plain receipt in English or Spanish (English by default,
// `menutech_restaurants.language` when set). `GET ?view=1&type=&id=&sig=&lang=`
// re-renders a sent email in the other language for the EN | ES switch; the
// signature is HMAC-SHA256 over "mailgun-email:view:<type>:<id>" using
// MAILGUN_VIEW_SECRET (or the service role key).

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const DEFAULT_DOMAIN = "mg.menutech.io";
const DEFAULT_BRAND_COLOR = "#ff9533";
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

// Cloudinary originals can be several MB; email clients need a small image.
function emailImageUrl(value: unknown): string {
  const url = safeUrl(value, "");
  if (!url.includes("res.cloudinary.com") || !url.includes("/upload/")) return url;
  const [base, hash] = url.split("#");
  const [prefix, rest] = base.split("/upload/");
  const segments = String(rest || "").split("/");
  if (!prefix || segments.length === 0) return url;
  const first = segments[0];
  const isVersion = /^v\d+$/.test(first);
  const isTransformation = !isVersion && (first.includes("_") || first.includes(","));
  if (isTransformation) segments.shift();
  const path = segments.join("/");
  if (!path) return url;
  return `${prefix}/upload/w_320,h_120,c_limit,q_auto/${path}${hash ? `#${hash}` : ""}`;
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

type Branding = {
  name: string;
  logo: string;
  color: string;
  phone: string;
  address: string;
  language: Lang;
};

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
    language: normalizeLang(fallback?.language) || "en",
  };

  if (!isUuid(userId)) return brand;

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
  // No platform logo: a restaurant without a logo shows its name only.
  brand.logo = emailImageUrl(logo);
  brand.language = normalizeLang(rest?.language) || normalizeLang(menuCfg.language) ||
    normalizeLang(webCfg.language) || brand.language;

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
  if (req.method === "GET") {
    return await handleViewRequest(req);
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
    const lang: Lang = normalizeLang(payload.lang ?? payload.language) || brand.language;

    const subject = sanitizeHeader(emailSubject(type, safeItem, brand, lang));
    const viewLinks = await buildViewLinks(type, itemId);
    const htmlContent = renderEmail(type, safeItem, brand, lang, viewLinks);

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

/**
 * Receipt-style HTML email templates (English / Spanish, no marketing copy).
 * Every string that comes from the database is already HTML-escaped by
 * sanitizeDeep(); restaurant branding is escaped here.
 */

type Lang = "en" | "es";
type ViewLinks = { en: string; es: string };

const EMAIL_FONT =
  "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

const TEXT: Record<Lang, Record<string, string>> = {
  en: {
    order: "Order",
    reservation: "Reservation",
    ready: "ready",
    status: "Status",
    date: "Date",
    time: "Time",
    type: "Type",
    pickup: "Pickup",
    delivery: "Delivery",
    scheduled: "Scheduled",
    payment: "Payment",
    paid: "Paid",
    unpaid: "Unpaid",
    customer: "Customer",
    guest: "Guest",
    phone: "Phone",
    email: "Email",
    address: "Address",
    reference: "Reference",
    notes: "Notes",
    items: "Items",
    itemColumn: "Item",
    amount: "Amount",
    subtotal: "Subtotal",
    deliveryFee: "Delivery fee",
    total: "Total",
    size: "Size",
    toppings: "Extras",
    unit: "Unit",
    guests: "Guests",
    requests: "Requests",
    preorder: "Pre-order",
    preorderTotal: "Pre-order total",
    status_pending: "Pending",
    status_accepted: "Accepted",
    status_confirmed: "Confirmed",
    status_preparing: "Preparing",
    status_finished: "Ready",
    status_attended: "Ready",
    status_delivered: "Delivered",
    status_cancelled: "Cancelled",
    status_rejected: "Rejected",
    payment_cash: "Cash",
    payment_online: "Card (online)",
    payment_card: "Card",
    payment_transfer: "Transfer",
  },
  es: {
    order: "Pedido",
    reservation: "Reserva",
    ready: "listo",
    status: "Estado",
    date: "Fecha",
    time: "Hora",
    type: "Tipo",
    pickup: "Recogida en local",
    delivery: "Entrega a domicilio",
    scheduled: "Programado",
    payment: "Pago",
    paid: "Pagado",
    unpaid: "Pendiente de pago",
    customer: "Cliente",
    guest: "Cliente",
    phone: "Teléfono",
    email: "Correo",
    address: "Dirección",
    reference: "Referencia",
    notes: "Notas",
    items: "Artículos",
    itemColumn: "Artículo",
    amount: "Importe",
    subtotal: "Subtotal",
    deliveryFee: "Costo de envío",
    total: "Total",
    size: "Tamaño",
    toppings: "Extras",
    unit: "Unitario",
    guests: "Personas",
    requests: "Solicitudes",
    preorder: "Pre-pedido",
    preorderTotal: "Total pre-pedido",
    status_pending: "Pendiente",
    status_accepted: "Aceptado",
    status_confirmed: "Confirmada",
    status_preparing: "En preparación",
    status_finished: "Listo",
    status_attended: "Lista",
    status_delivered: "Entregado",
    status_cancelled: "Cancelado",
    status_rejected: "Rechazado",
    payment_cash: "Efectivo",
    payment_online: "Tarjeta (en línea)",
    payment_card: "Tarjeta",
    payment_transfer: "Transferencia",
  },
};

const MONTHS: Record<Lang, string[]> = {
  en: ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"],
  es: ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"],
};

function t(lang: Lang, key: string): string {
  return TEXT[lang]?.[key] ?? TEXT.en[key] ?? key;
}

function normalizeLang(value: unknown): "" | Lang {
  const clean = String(value ?? "").toLowerCase().trim();
  if (clean.startsWith("es")) return "es";
  if (clean.startsWith("en")) return "en";
  return "";
}

function parseDbDate(value: unknown): Date | null {
  const raw = String(value ?? "").trim();
  if (!raw) return null;
  const iso = raw
    .replace(" ", "T")
    .replace(/(\.\d{3})\d+/, "$1")
    .replace(/([+-]\d{2})(\d{2})$/, "$1:$2");
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : date;
}

function formatDate(value: unknown, lang: Lang, withTime = true): string {
  const date = parseDbDate(value);
  if (!date) return escapeHtml(value);
  const day = date.getUTCDate();
  const month = MONTHS[lang][date.getUTCMonth()];
  const year = date.getUTCFullYear();
  const calendar = lang === "es" ? `${day} ${month} ${year}` : `${month} ${day}, ${year}`;
  if (!withTime) return calendar;
  const hours = String(date.getUTCHours()).padStart(2, "0");
  const minutes = String(date.getUTCMinutes()).padStart(2, "0");
  return `${calendar} · ${hours}:${minutes} UTC`;
}

function statusLabel(value: unknown, lang: Lang): string {
  const status = String(value ?? "").toLowerCase().trim();
  if (!status) return "";
  return TEXT[lang][`status_${status}`] ?? escapeHtml(status);
}

function paymentLabel(value: unknown, lang: Lang): string {
  const method = String(value ?? "").toLowerCase().trim();
  if (!method) return t(lang, "payment_cash");
  if (method.includes("online")) return t(lang, "payment_online");
  if (method.includes("card") || method.includes("tarjeta")) return t(lang, "payment_card");
  if (method.includes("transfer")) return t(lang, "payment_transfer");
  return t(lang, "payment_cash");
}

function toNumber(value: unknown): number {
  const amount = parseFloat(String(value ?? "0"));
  return Number.isFinite(amount) ? amount : 0;
}

function money(value: number): string {
  return `$${value.toFixed(2)}`;
}

function shortId(item: any): string {
  return String(item?.id || "").trim().slice(0, 8).toUpperCase();
}

function detailRow(label: string, value: string): string {
  if (!value) return "";
  return `<tr>
    <td style="padding:5px 0;font-family:${EMAIL_FONT};font-size:12px;line-height:1.5;color:#6b7280;width:38%;vertical-align:top;">${label}</td>
    <td style="padding:5px 0;font-family:${EMAIL_FONT};font-size:13px;line-height:1.5;color:#111827;vertical-align:top;">${value}</td>
  </tr>`;
}

function sectionTitle(label: string): string {
  return `<div style="margin:0 0 8px 0;font-family:${EMAIL_FONT};font-size:11px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:#6b7280;">${label}</div>`;
}

function itemMeta(it: any, qty: number, lang: Lang): string {
  const unit = toNumber(it?.price);
  const toppings = Array.isArray(it?.toppings) ? it.toppings.filter(Boolean) : [];
  return [
    it?.size ? `${t(lang, "size")}: ${it.size}` : "",
    toppings.length ? `${t(lang, "toppings")}: ${toppings.join(", ")}` : "",
    it?.instructions ? `${t(lang, "notes")}: ${it.instructions}` : "",
    qty > 1 && unit > 0 ? `${t(lang, "unit")}: ${money(unit)}` : "",
  ].filter(Boolean).join(" &middot; ");
}

function itemRow(it: any, lang: Lang): string {
  const qty = Number(it?.quantity) > 0 ? Number(it.quantity) : 1;
  const line = toNumber(it?.price) * qty;
  const meta = itemMeta(it, qty, lang);
  const name = it?.name || t(lang, "itemColumn");
  return `<tr>
    <td style="padding:9px 0;border-bottom:1px solid #eef0f3;font-family:${EMAIL_FONT};font-size:13px;line-height:1.5;color:#111827;vertical-align:top;">
      ${qty} &times; ${name}
      ${meta ? `<div style="font-size:11px;color:#6b7280;padding-top:2px;">${meta}</div>` : ""}
    </td>
    <td align="right" style="padding:9px 0 9px 12px;border-bottom:1px solid #eef0f3;font-family:${EMAIL_FONT};font-size:13px;line-height:1.5;color:#111827;white-space:nowrap;vertical-align:top;">${money(line)}</td>
  </tr>`;
}

function itemsTable(rows: string, lang: Lang): string {
  return `<table width="100%" border="0" cellpadding="0" cellspacing="0" role="presentation" style="width:100%;border-collapse:collapse;">
    <tr>
      <td style="padding:0 0 6px 0;border-bottom:1px solid #d1d5db;font-family:${EMAIL_FONT};font-size:10px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:#6b7280;">${t(lang, "itemColumn")}</td>
      <td align="right" style="padding:0 0 6px 12px;border-bottom:1px solid #d1d5db;font-family:${EMAIL_FONT};font-size:10px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:#6b7280;">${t(lang, "amount")}</td>
    </tr>
    ${rows}
  </table>`;
}

function totalRow(label: string, value: string, emphasis: boolean, brandColor: string): string {
  const weight = emphasis ? 700 : 400;
  const size = emphasis ? 15 : 13;
  const padding = emphasis ? "12px 0 0 0" : "6px 0 0 0";
  return `<tr>
    <td style="padding:${padding};font-family:${EMAIL_FONT};font-size:${size}px;font-weight:${weight};color:${emphasis ? "#111827" : "#6b7280"};">${label}</td>
    <td align="right" style="padding:${padding};font-family:${EMAIL_FONT};font-size:${size}px;font-weight:${weight};color:${emphasis ? brandColor : "#111827"};white-space:nowrap;">${value}</td>
  </tr>`;
}

function languageSwitch(lang: Lang, links: ViewLinks | null): string {
  if (!links) return "";
  const codes: Lang[] = ["en", "es"];
  const parts = codes.map((code) => {
    const label = code.toUpperCase();
    return code === lang
      ? `<span style="font-family:${EMAIL_FONT};font-size:11px;font-weight:700;color:#111827;">${label}</span>`
      : `<a href="${escapeHtml(links[code])}" style="font-family:${EMAIL_FONT};font-size:11px;color:#6b7280;text-decoration:none;">${label}</a>`;
  });
  return `${parts[0]}<span style="font-family:${EMAIL_FONT};font-size:11px;color:#d1d5db;padding:0 6px;">|</span>${parts[1]}`;
}

function htmlShell(opts: {
  lang: Lang;
  title: string;
  heading: string;
  brand: Branding;
  links: ViewLinks | null;
  body: string;
}): string {
  const name = escapeHtml(opts.brand.name);
  const contact = [opts.brand.address, opts.brand.phone]
    .map((value) => String(value ?? "").trim())
    .filter(Boolean)
    .map((value) => escapeHtml(value))
    .join(" &middot; ");
  const logo = safeUrl(opts.brand.logo, "");
  const brandColor = safeColor(opts.brand.color);

  return `<!DOCTYPE html>
<html lang="${opts.lang}">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light">
  <title>${opts.title}</title>
</head>
<body style="margin:0;padding:0;background-color:#f2f3f5;">
  <table width="100%" border="0" cellpadding="0" cellspacing="0" role="presentation" style="background-color:#f2f3f5;padding:24px 12px;">
    <tr>
      <td align="center">
        <table width="100%" border="0" cellpadding="0" cellspacing="0" role="presentation" style="width:100%;max-width:620px;background-color:#ffffff;border:1px solid #e5e7eb;border-radius:6px;">

          <tr><td style="height:3px;background-color:${brandColor};font-size:0;line-height:0;">&nbsp;</td></tr>

          <tr>
            <td style="padding:24px 28px 18px 28px;">
              <table width="100%" border="0" cellpadding="0" cellspacing="0" role="presentation" style="width:100%;">
                <tr>
                  <td align="left" style="vertical-align:middle;">
                    ${logo ? `<img src="${logo}" alt="${name}" style="display:block;max-height:48px;max-width:190px;border:0;margin:0 0 8px 0;">` : ""}
                    <div style="font-family:${EMAIL_FONT};font-size:16px;font-weight:700;color:#111827;line-height:1.4;">${name}</div>
                  </td>
                  <td align="right" style="vertical-align:top;white-space:nowrap;">${languageSwitch(opts.lang, opts.links)}</td>
                </tr>
              </table>
            </td>
          </tr>

          <tr><td style="padding:0 28px;"><div style="border-top:1px solid #e5e7eb;font-size:0;line-height:0;">&nbsp;</div></td></tr>

          <tr>
            <td style="padding:20px 28px 0 28px;">
              <div style="font-family:${EMAIL_FONT};font-size:19px;font-weight:700;color:#111827;line-height:1.3;">${opts.heading}</div>
            </td>
          </tr>

          <tr><td style="padding:16px 28px 28px 28px;">${opts.body}</td></tr>

          <tr>
            <td style="padding:16px 28px;background-color:#fafafa;border-top:1px solid #e5e7eb;">
              <div style="font-family:${EMAIL_FONT};font-size:12px;color:#6b7280;line-height:1.6;">${name}${contact ? `<br>${contact}` : ""}</div>
              <div style="font-family:${EMAIL_FONT};font-size:11px;color:#9ca3af;padding-top:10px;">@Menutech</div>
            </td>
          </tr>

        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

function renderOrderEmailTemplate(
  data: { item: any; brand: Branding; lang: Lang; links: ViewLinks | null },
): string {
  const { item, brand, lang, links } = data;
  const brandColor = safeColor(brand.color);
  const id = shortId(item);
  const heading = id ? `${t(lang, "order")} #${id}` : t(lang, "order");

  const items = Array.isArray(item.items) ? item.items.filter(Boolean) : [];
  const deliveryFee = toNumber(item.delivery_fee ?? item.deliveryFee);
  const total = toNumber(item.total ?? item.total_amount ?? item.totalAmount);
  const subtotal = item.subtotal !== undefined && item.subtotal !== null
    ? toNumber(item.subtotal)
    : Math.max(total - deliveryFee, 0);

  const orderType = String(item.order_type || item.orderType || "").toLowerCase();
  const zone = item.delivery_zone_name || item.deliveryZoneName || "";
  const typeValue = orderType === "delivery"
    ? `${t(lang, "delivery")}${zone ? ` (${zone})` : ""}`
    : t(lang, "pickup");
  const schedule = String(item.delivery_time_mode || "").toLowerCase() === "later"
    ? [
      item.delivery_date ? formatDate(item.delivery_date, lang, false) : "",
      item.delivery_time || "",
    ].filter(Boolean).join(" · ")
    : "";

  const isOnline = String(item.payment_method || "").toLowerCase() === "online";
  const paymentStatus = String(item.payment_status || "").toLowerCase();
  const paymentValue = [
    paymentLabel(item.payment_method, lang),
    paymentStatus === "paid" ? t(lang, "paid") : isOnline && paymentStatus === "unpaid" ? t(lang, "unpaid") : "",
  ].filter(Boolean).join(" · ");

  const details = `
    <table width="100%" border="0" cellpadding="0" cellspacing="0" role="presentation" style="width:100%;border-collapse:collapse;">
      ${detailRow(t(lang, "status"), `<strong style="color:${brandColor};">${statusLabel(item.status, lang)}</strong>`)}
      ${detailRow(t(lang, "date"), formatDate(item.created_at, lang))}
      ${detailRow(t(lang, "type"), typeValue)}
      ${detailRow(t(lang, "scheduled"), schedule)}
      ${detailRow(t(lang, "payment"), paymentValue)}
      ${detailRow(t(lang, "customer"), item.customer_name || item.customerName || "")}
      ${detailRow(t(lang, "phone"), item.customer_phone || item.customerPhone || "")}
      ${detailRow(t(lang, "email"), item.customer_email || item.customerEmail || "")}
      ${orderType === "delivery" ? detailRow(t(lang, "address"), item.address || "") : ""}
      ${orderType === "delivery" ? detailRow(t(lang, "reference"), item.reference || "") : ""}
      ${detailRow(t(lang, "notes"), item.customer_notes || item.customerNotes || "")}
    </table>`;

  const itemsBlock = items.length
    ? `<div style="padding:24px 0 0 0;">
        ${sectionTitle(t(lang, "items"))}
        ${itemsTable(items.map((it: any) => itemRow(it, lang)).join(""), lang)}
      </div>`
    : "";

  const totals = `
    <table width="100%" border="0" cellpadding="0" cellspacing="0" role="presentation" style="width:100%;border-collapse:collapse;">
      ${deliveryFee > 0 ? totalRow(t(lang, "subtotal"), money(subtotal), false, brandColor) : ""}
      ${deliveryFee > 0 ? totalRow(t(lang, "deliveryFee"), money(deliveryFee), false, brandColor) : ""}
      ${totalRow(t(lang, "total"), money(total), true, brandColor)}
    </table>`;

  return htmlShell({
    lang,
    title: heading,
    heading,
    brand,
    links,
    body: `${details}${itemsBlock}<div style="padding:16px 0 0 0;">${totals}</div>`,
  });
}

function renderReservationEmailTemplate(
  data: { item: any; brand: Branding; lang: Lang; links: ViewLinks | null },
): string {
  const { item, brand, lang, links } = data;
  const brandColor = safeColor(brand.color);
  const id = shortId(item);
  const heading = id ? `${t(lang, "reservation")} #${id}` : t(lang, "reservation");

  const preorder = Array.isArray(item.preorder_items) ? item.preorder_items.filter(Boolean) : [];
  const preorderTotal = preorder.reduce(
    (sum: number, it: any) => sum + toNumber(it?.price) * (Number(it?.quantity) > 0 ? Number(it.quantity) : 1),
    0,
  );

  const details = `
    <table width="100%" border="0" cellpadding="0" cellspacing="0" role="presentation" style="width:100%;border-collapse:collapse;">
      ${detailRow(t(lang, "status"), `<strong style="color:${brandColor};">${statusLabel(item.status, lang)}</strong>`)}
      ${detailRow(t(lang, "date"), formatDate(item.reservation_date || item.reservationDate, lang, false))}
      ${detailRow(t(lang, "time"), item.reservation_time || item.reservationTime || "")}
      ${detailRow(t(lang, "guests"), String(item.party_size || item.partySize || item.guests_count || ""))}
      ${detailRow(t(lang, "guest"), item.customer_name || item.customerName || "")}
      ${detailRow(t(lang, "phone"), item.customer_phone || item.customerPhone || "")}
      ${detailRow(t(lang, "email"), item.customer_email || item.customerEmail || "")}
      ${detailRow(t(lang, "requests"), item.comments || "")}
    </table>`;

  const preorderBlock = preorder.length
    ? `<div style="padding:24px 0 0 0;">
        ${sectionTitle(t(lang, "preorder"))}
        ${itemsTable(preorder.map((it: any) => itemRow(it, lang)).join(""), lang)}
        ${preorderTotal > 0
          ? `<table width="100%" border="0" cellpadding="0" cellspacing="0" role="presentation" style="width:100%;border-collapse:collapse;">
              ${totalRow(t(lang, "preorderTotal"), money(preorderTotal), true, brandColor)}
            </table>`
          : ""}
      </div>`
    : "";

  return htmlShell({
    lang,
    title: heading,
    heading,
    brand,
    links,
    body: `${details}${preorderBlock}`,
  });
}

function renderEmail(
  type: string,
  item: any,
  brand: Branding,
  lang: Lang,
  links: ViewLinks | null = null,
): string {
  return type === "reservation"
    ? renderReservationEmailTemplate({ item, brand, lang, links })
    : renderOrderEmailTemplate({ item, brand, lang, links });
}

function emailSubject(type: string, item: any, brand: Branding, lang: Lang): string {
  const id = shortId(item);
  const noun = type === "reservation" ? t(lang, "reservation") : t(lang, "order");
  const label = id ? `${noun} #${id}` : noun;
  return `${label} ${t(lang, "ready")} - ${brand.name}`;
}

/**
 * Language switch links. The rendered email is served back by this same function
 * (GET ?view=1) so the customer can read the ticket in the other language.
 * The signature binds the link to the order id and is derived from a server secret,
 * so the id alone is not enough to read an order.
 */
async function signViewToken(type: string, id: string): Promise<string> {
  const secret = readSecret("MAILGUN_VIEW_SECRET", "mailgunViewSecret") || SERVICE_ROLE_KEY;
  if (!secret) return "";
  try {
    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const signature = await crypto.subtle.sign(
      "HMAC",
      key,
      new TextEncoder().encode(`mailgun-email:view:${type}:${id}`),
    );
    return Array.from(new Uint8Array(signature))
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");
  } catch (err) {
    console.warn("View token error:", err);
    return "";
  }
}

function safeEqual(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function buildViewLinks(type: string, id: string): Promise<ViewLinks | null> {
  if (!SUPABASE_URL || !isUuid(id)) return null;
  const signature = await signViewToken(type, id);
  if (!signature) return null;
  const base = `${SUPABASE_URL}/functions/v1/mailgun-email?view=1&type=${type}&id=${id}` +
    `&sig=${signature}&lang=`;
  return { en: `${base}en`, es: `${base}es` };
}

function htmlResponse(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: {
      ...corsHeaders,
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Robots-Tag": "noindex, nofollow",
      "Referrer-Policy": "no-referrer",
      "Content-Security-Policy":
        "default-src 'none'; img-src https: data:; style-src 'unsafe-inline'",
    },
  });
}

function viewErrorPage(message: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(message)}</title>
</head>
<body style="margin:0;padding:48px 16px;background-color:#f2f3f5;font-family:${EMAIL_FONT};text-align:center;color:#111827;">
  <p style="margin:0;font-size:14px;">${escapeHtml(message)}</p>
</body>
</html>`;
}

async function handleViewRequest(req: Request): Promise<Response> {
  const params = new URL(req.url).searchParams;
  const type = params.get("type") === "reservation" ? "reservation" : "order";
  const id = String(params.get("id") || "").trim();
  const lang = normalizeLang(params.get("lang")) || "en";

  if (!isUuid(id)) return htmlResponse(viewErrorPage("This link is not valid."), 400);

  const expected = await signViewToken(type, id);
  if (!safeEqual(String(params.get("sig") || ""), expected)) {
    return htmlResponse(viewErrorPage("This link is not valid."), 403);
  }

  const table = type === "order" ? "menutech_orders" : "menutech_reservations";
  const row = (await dbSelect(table, `select=*&id=eq.${id}&limit=1`))?.[0];
  if (!row) return htmlResponse(viewErrorPage("This record no longer exists."), 404);

  const brand = await resolveBranding(String(row.user_id || ""), {});
  const item = sanitizeDeep(row) as Record<string, any>;
  const links = await buildViewLinks(type, id);
  return htmlResponse(renderEmail(type, item, brand, lang, links));
}
