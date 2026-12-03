require("dotenv").config();
const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const jwt = require("jsonwebtoken");
const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const { PrismaClient } = require("@prisma/client");

const app = express();
const db = new PrismaClient();
const PORT = process.env.PORT || 4000;

const OTP_TTL_MINUTES = +(process.env.OTP_TTL_MINUTES || 10);
const SESSION_TTL = process.env.SESSION_TTL || "7d";
const REMEMBER_SESSION_TTL = process.env.REMEMBER_SESSION_TTL || "30d";
const DEVICE_TTL_DAYS = +(process.env.DEVICE_TTL_DAYS || 180);
const isProd = process.env.NODE_ENV === "production";

app.set("trust proxy", 1);
app.use(helmet());
app.use(cors({ origin: process.env.CLIENT_ORIGIN ? process.env.CLIENT_ORIGIN.split(",") : true }));
const jsonParser = express.json({ limit: "1mb" });
app.use((req, res, next) => {
  // Vercel parses JSON bodies before invoking the function. Re-reading an
  // already-consumed stream with express.json() would fail, so only parse when
  // the body has not been provided by the platform.
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === "string" && req.body.length) {
      try {
        req.body = JSON.parse(req.body);
      } catch {
        /* leave the raw string for the route to handle */
      }
    }
    return next();
  }
  return jsonParser(req, res, next);
});
app.use(
  "/api/auth",
  rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: true, legacyHeaders: false })
);

const sha256 = (value) => crypto.createHash("sha256").update(String(value)).digest("hex");
const money = (n) => Number(n).toLocaleString("en-US") + " RWF";
const rwf = (n) => Number(n || 0).toLocaleString("en-US") + " RWF";
const norm = (value) => String(value || "").trim().toLowerCase();
const isEmail = (value) => /^\S+@\S+\.\S+$/.test(value);
// The owner account is always admin; ADMIN_EMAIL can add more (comma separated).
const ADMIN_EMAIL = norm(process.env.ADMIN_EMAIL || "benirabok@gmail.com");
const ADMIN_EMAILS = new Set(
  [ADMIN_EMAIL, "benirabok@gmail.com"]
    .flatMap((value) => String(value || "").split(",").map(norm))
    .filter(Boolean)
);
const isAdminEmail = (value) => ADMIN_EMAILS.has(norm(value));
const safeEqual = (a, b) => {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
};
const ref = () =>
  "NB-" + Date.now().toString(36).toUpperCase() + "-" + crypto.randomBytes(2).toString("hex").toUpperCase();

const PRICING_TYPES = ["FIXED", "FROM", "MONTHLY", "SESSION", "VIDEO", "PROJECT", "CUSTOM"];
const slugify = (value) =>
  String(value || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\w\s-]/g, "")
    .trim()
    .replace(/[\s_]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "") || "item";

async function uniqueCategorySlug(name) {
  const base = slugify(name);
  let slug = base;
  let n = 1;
  while (await db.serviceCategory.findUnique({ where: { slug } })) slug = `${base}-${++n}`;
  return slug;
}

async function uniqueServiceSlug(categoryId, name) {
  const base = slugify(name);
  let slug = base;
  let n = 1;
  while (await db.service.findUnique({ where: { categoryId_slug: { categoryId, slug } } })) {
    slug = `${base}-${++n}`;
  }
  return slug;
}

function normalizePricing(body) {
  const pricingType = PRICING_TYPES.includes(String(body.pricingType || ""))
    ? String(body.pricingType)
    : "FIXED";
  if (pricingType === "CUSTOM") {
    return { pricingType, price: null, priceUnit: String(body.priceUnit || "").trim() || null };
  }
  const price = Math.round(Number(body.price));
  if (!Number.isFinite(price) || price <= 0) return null;
  const defaults = { MONTHLY: "/month", SESSION: "/session", VIDEO: "/video", PROJECT: "/project" };
  return {
    pricingType,
    price,
    priceUnit: String(body.priceUnit || "").trim() || defaults[pricingType] || null,
  };
}

function optionalInt(value) {
  if (value === "" || value === null || value === undefined) return null;
  const n = Math.round(Number(value));
  return Number.isFinite(n) ? n : null;
}
const publicUser = (user) => ({
  id: user.id,
  email: user.email,
  name: user.name || null,
  isAdmin: isAdminEmail(user.email),
});
const signToken = (user, remember) =>
  jwt.sign({ sub: user.id }, process.env.JWT_SECRET, {
    expiresIn: remember ? REMEMBER_SESSION_TTL : SESSION_TTL,
  });

function appOrigin(req) {
  if (process.env.APP_URL) return process.env.APP_URL.replace(/\/$/, "");
  const proto = String(req.headers["x-forwarded-proto"] || req.protocol || "https").split(",")[0];
  const host = String(req.headers["x-forwarded-host"] || req.get("host") || "").split(",")[0];
  return host ? `${proto}://${host}` : "";
}

function verifyBenixSignature(req) {
  const secret = process.env.BENIXPAY_WEBHOOK_SECRET;
  if (!secret) return false;
  const header = String(req.headers["x-benixpay-signature"] || "");
  const parts = {};
  header.split(",").forEach((part) => {
    const index = part.indexOf("=");
    if (index > 0) parts[part.slice(0, index).trim()] = part.slice(index + 1).trim();
  });
  if (!parts.t || !parts.v1) return false;
  const body = typeof req.body === "string" ? req.body : JSON.stringify(req.body || {});
  const expected = crypto
    .createHmac("sha256", secret)
    .update(`${parts.t}.${body}`)
    .digest("hex");
  const received = parts.v1;
  return received.length === expected.length && crypto.timingSafeEqual(Buffer.from(received), Buffer.from(expected));
}

const escapeHtml = (value) =>
  String(value == null ? "" : value).replace(/[&<>"']/g, (char) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char])
  );

function emailLayout(title, content, settings) {
  const s = settings || {};
  const footer = `${escapeHtml(s.companyName || "NebeluRw Co. Ltd")} · ${escapeHtml(
    s.email || "benirabok@gmail.com"
  )} · ${escapeHtml(s.phone || "0783987223")} · ${escapeHtml(s.website || "www.benix.space")}`;
  return `<!doctype html>
<html>
  <body style="margin:0;padding:0;background:#f5f8fc;font-family:Arial,Helvetica,sans-serif;color:#172b42;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f5f8fc;padding:24px 12px;">
      <tr><td align="center">
        <table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#ffffff;border:1px solid #e2eaf1;border-radius:14px;overflow:hidden;">
          <tr><td style="background:#102a4c;padding:24px 28px;">
            <div style="font-size:22px;font-weight:800;letter-spacing:2px;color:#ffffff;">NEBELURW</div>
            <div style="font-size:10px;letter-spacing:2px;color:#a6e1e4;margin-top:4px;">CREATIVE • DIGITAL • TECHNOLOGY</div>
          </td></tr>
          <tr><td style="padding:28px;">
            <h1 style="margin:0 0 16px;font-size:20px;line-height:1.3;color:#102a4c;">${escapeHtml(title)}</h1>
            ${content}
          </td></tr>
          <tr><td style="background:#0d2138;padding:18px 28px;color:#b9c9d8;font-size:11px;line-height:1.7;">
            ${footer}
          </td></tr>
        </table>
      </td></tr>
    </table>
  </body>
</html>`;
}

function updateEmailText(request, updated, body) {
  return [
    `Project update for ${request.reference}`,
    `Service: ${request.serviceName}`,
    `Status: ${String(updated.status || "").replaceAll("_", " ")}`,
    updated.agreedPrice != null ? `Agreed amount: ${money(updated.agreedPrice)}` : "",
    updated.decisionNote ? `Note: ${updated.decisionNote}` : "",
    body.updateTitle ? `Progress: ${body.updateTitle}` : "",
    body.updateMessage ? `Message: ${body.updateMessage}` : "",
    body.imageUrl ? `Image: ${body.imageUrl}` : "",
    updated.reportUrl ? `Report: ${updated.reportUrl}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

function updateEmailHtml(request, updated, body) {
  const rows = [
    ["Reference", request.reference],
    ["Service", request.serviceName],
    ["Status", String(updated.status || "").replaceAll("_", " ")],
    ["Agreed amount", updated.agreedPrice != null ? money(updated.agreedPrice) : ""],
    ["Quotation / note", updated.decisionNote || ""],
    ["Progress", body.updateTitle || ""],
    ["Message", body.updateMessage || ""],
  ].filter(([, value]) => value);
  const rowsHtml = rows
    .map(
      ([label, value]) =>
        `<tr><td style="padding:7px 0;color:#73869a;font-size:12px;width:150px;vertical-align:top;">${escapeHtml(
          label
        )}</td><td style="padding:7px 0;color:#172b42;font-size:13px;font-weight:600;line-height:1.5;">${escapeHtml(
          value
        )}</td></tr>`
    )
    .join("");
  const buttons = [];
  if (body.imageUrl) {
    buttons.push(
      `<a href="${escapeHtml(
        body.imageUrl
      )}" style="display:inline-block;margin:4px 8px 4px 0;padding:10px 16px;border-radius:8px;background:#1769aa;color:#ffffff;font-size:13px;font-weight:700;text-decoration:none;">View progress image</a>`
    );
  }
  if (updated.reportUrl) {
    buttons.push(
      `<a href="${escapeHtml(
        updated.reportUrl
      )}" style="display:inline-block;margin:4px 8px 4px 0;padding:10px 16px;border-radius:8px;background:#f2b63d;color:#102a4c;font-size:13px;font-weight:700;text-decoration:none;">Open final report</a>`
    );
  }
  return emailLayout(
    `Project update — ${request.reference}`,
    `<p style="margin:0 0 12px;font-size:14px;line-height:1.6;">Hello${
      request.user?.name ? " " + escapeHtml(request.user.name) : ""
    },</p>
     <p style="margin:0 0 18px;font-size:14px;line-height:1.6;">NebeluRw has an update on your project.</p>
     <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-top:1px solid #eef2f6;border-bottom:1px solid #eef2f6;">${rowsHtml}</table>
     ${buttons.length ? `<div style="margin-top:18px;">${buttons.join("")}</div>` : ""}
     <p style="margin:18px 0 0;font-size:13px;line-height:1.6;color:#73869a;">You can also follow this update in your client dashboard.</p>`
  );
}

async function sendEmail(to, subject, text, html) {
  if (!process.env.RESEND_API_KEY || !process.env.RESEND_FROM) {
    if (isProd) throw new Error("Resend is not configured");
    console.log(`[dev email] to=${to} subject=${subject}\n${text}`);
    return { dev: true };
  }
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ from: process.env.RESEND_FROM, to: [to], subject, text, ...(html ? { html } : {}) }),
  });
  if (!response.ok) {
    const detail = await response.text();
    throw new Error(`Resend email failed: ${detail}`);
  }
  return response.json();
}

const DEFAULT_SETTINGS = {
  companyName: "NebeluRw Co. Ltd",
  email: "benirabok@gmail.com",
  phone: "0783987223",
  whatsapp: "0783987223",
  website: "www.benix.space",
  invoiceFooter: "Thank you for choosing NebeluRw. Please contact us if you need anything else.",
};

async function getSettings() {
  const settings = { ...DEFAULT_SETTINGS };
  try {
    const rows = await db.setting.findMany();
    for (const row of rows) if (row.value) settings[row.key] = row.value;
  } catch (error) {
    console.error("Could not load settings", error.message);
  }
  return settings;
}

const invoiceAmount = (request) => request.agreedPrice ?? request.cataloguePrice;
const isInvoicePaid = (request) =>
  !!request.invoicePaidAt || (request.payments || []).some((payment) => payment.status === "PAID");

async function newInvoiceNumber() {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const number = `INV-${new Date().getFullYear()}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
    const exists = await db.serviceRequest.findUnique({ where: { invoiceNumber: number } });
    if (!exists) return number;
  }
  return `INV-${Date.now().toString(36).toUpperCase()}`;
}

function invoicePageHtml(request, settings, paid) {
  const amount = invoiceAmount(request);
  const paidAt = paid ? request.invoicePaidAt || (request.payments || []).find((p) => p.status === "PAID")?.paidAt : null;
  const issued = request.invoiceIssuedAt || request.createdAt;
  const rows = [
    ["Invoice number", request.invoiceNumber || "—"],
    ["Order reference", request.reference],
    ["Invoice date", new Date(issued).toLocaleDateString()],
    ["Status", paid ? "PAID" : "AWAITING PAYMENT"],
    ["Service", `${request.serviceName} (${request.serviceGroup})`],
    ...(paidAt ? [["Paid on", new Date(paidAt).toLocaleDateString()]] : []),
  ];
  const rowsHtml = rows
    .map(
      ([label, value]) =>
        `<tr><td>${escapeHtml(label)}</td><td><b>${escapeHtml(value)}</b></td></tr>`
    )
    .join("");
  return `<!doctype html>
<html><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><title>Invoice ${escapeHtml(
    request.invoiceNumber || request.reference
  )}</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f5f8fc;font-family:Arial,Helvetica,sans-serif;color:#172b42;padding:32px 16px}
.sheet{max-width:820px;margin:0 auto;background:#fff;border:1px solid #e2eaf1;border-radius:16px;overflow:hidden}
.head{background:#102a4c;color:#fff;padding:28px 32px;display:flex;justify-content:space-between;gap:16px;flex-wrap:wrap}
.brand{font-size:24px;font-weight:800;letter-spacing:2px}.brand small{display:block;font-size:10px;letter-spacing:2px;color:#a6e1e4;margin-top:4px}
.head h1{margin:0;font-size:18px;font-weight:600;text-align:right}
.body{padding:32px}.meta{display:grid;grid-template-columns:1fr 1fr;gap:24px;margin-bottom:24px}
.meta h3{margin:0 0 6px;font-size:11px;letter-spacing:1.5px;color:#078a96}.meta p{margin:2px 0;font-size:13px;line-height:1.5}
table{width:100%;border-collapse:collapse}td{padding:10px 0;border-bottom:1px solid #eef2f6;font-size:13px;vertical-align:top}
td:first-child{color:#73869a;width:200px}.status{display:inline-block;padding:4px 10px;border-radius:999px;font-size:11px;font-weight:800;letter-spacing:1px}
.paid{background:#e7f6ee;color:#0a7b4f}.unpaid{background:#fdf2e3;color:#b25e09}.total{margin-top:20px;text-align:right;font-size:22px;font-weight:800;color:#102a4c}
.foot{padding:18px 32px;background:#0d2138;color:#b9c9d8;font-size:11px;line-height:1.7}
.actions{max-width:820px;margin:16px auto 0;display:flex;gap:10px;justify-content:flex-end}
.actions button{border:0;border-radius:9px;background:#1769aa;color:#fff;font-weight:700;padding:11px 18px;cursor:pointer}
@media print{body{background:#fff;padding:0}.sheet{border:0;border-radius:0}.actions{display:none}@page{size:A4;margin:14mm}}
@media(max-width:640px){.meta{grid-template-columns:1fr}.head h1{text-align:left}}
</style></head>
<body>
<div class="actions"><button onclick="window.print()">Download / print invoice (PDF)</button></div>
<div class="sheet">
<div class="head"><div class="brand">NEBELURW<small>CREATIVE • DIGITAL • TECHNOLOGY</small></div><div><h1>INVOICE</h1><div style="font-size:12px;color:#a6e1e4;margin-top:6px;">${escapeHtml(
    request.invoiceNumber || ""
  )}</div></div></div>
<div class="body">
<div class="meta">
<div><h3>BILLED TO</h3><p><b>${escapeHtml(request.user?.name || request.user?.email || "Client")}</b></p><p>${escapeHtml(
    request.user?.email || ""
  )}</p>${request.whatsapp ? `<p>WhatsApp: ${escapeHtml(request.whatsapp)}</p>` : ""}</div>
<div><h3>FROM</h3><p><b>${escapeHtml(settings.companyName)}</b></p><p>${escapeHtml(
    settings.email
  )}</p><p>${escapeHtml(settings.phone)}</p><p>${escapeHtml(settings.website)}</p></div>
</div>
<table>${rowsHtml}</table>
<div class="total">${paid ? "Amount paid" : "Amount due"}: ${escapeHtml(money(amount))}</div>
<p style="margin:18px 0 0;font-size:12px;color:#73869a;">${escapeHtml(request.description)}</p>
</div>
<div class="foot">${escapeHtml(settings.invoiceFooter)}<br/>${escapeHtml(settings.companyName)} · ${escapeHtml(
    settings.email
  )} · ${escapeHtml(settings.phone)} · ${escapeHtml(settings.website)}</div>
</div>
</body></html>`;
}

function invoiceEmailHtml(request, settings, paid, origin) {
  const url = `${origin}/api/invoices/${request.invoiceToken}`;
  const rows = [
    ["Invoice number", request.invoiceNumber || "—"],
    ["Order reference", request.reference],
    ["Service", request.serviceName],
    ["Amount", money(invoiceAmount(request))],
    ["Status", paid ? "PAID" : "AWAITING PAYMENT"],
  ];
  const rowsHtml = rows
    .map(
      ([label, value]) =>
        `<tr><td style="padding:7px 0;color:#73869a;font-size:12px;width:150px;">${escapeHtml(
          label
        )}</td><td style="padding:7px 0;color:#172b42;font-size:13px;font-weight:600;">${escapeHtml(
          value
        )}</td></tr>`
    )
    .join("");
  return emailLayout(
    `${paid ? "Paid invoice" : "Invoice"} ${request.invoiceNumber || request.reference}`,
    `<p style="margin:0 0 12px;font-size:14px;line-height:1.6;">Hello${
      request.user?.name ? " " + escapeHtml(request.user.name) : ""
    },</p><p style="margin:0 0 18px;font-size:14px;line-height:1.6;">${
      paid
        ? "Your payment has been confirmed. Here is your paid invoice."
        : request.source === "ADMIN"
        ? "We have created this service request for you. Your invoice is below."
        : "Thank you for your order. Your invoice is ready."
    }</p><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-top:1px solid #eef2f6;border-bottom:1px solid #eef2f6;">${rowsHtml}</table>
     <p style="text-align:center;margin:22px 0;"><a href="${escapeHtml(
       url
     )}" style="display:inline-block;padding:12px 20px;border-radius:9px;background:#1769aa;color:#ffffff;font-size:13px;font-weight:700;text-decoration:none;">View / download invoice</a></p>
     <p style="margin:0;font-size:11px;line-height:1.6;color:#73869a;word-break:break-all;">If the button does not work: ${escapeHtml(
       url
     )}</p>`,
    settings
  );
}

async function sendInvoiceEmail(request, user, { paid, origin }) {
  const settings = await getSettings();
  const subject = `${paid ? "Paid invoice" : "Invoice"} ${request.invoiceNumber || request.reference} — NebeluRw`;
  const text = `Invoice ${request.invoiceNumber || ""}\nOrder: ${request.reference}\nService: ${
    request.serviceName
  }\nAmount: ${money(invoiceAmount(request))}\nStatus: ${
    paid ? "PAID" : "AWAITING PAYMENT"
  }\nView / download: ${origin}/api/invoices/${request.invoiceToken}`;
  return sendEmail(user.email, subject, text, invoiceEmailHtml(request, settings, paid, origin));
}

function benixpayBase() {
  return (process.env.BENIXPAY_BASE_URL || "https://www.benix.space").replace(/\/$/, "");
}

async function reconcilePayment(paymentId, req) {
  const payment = await db.payment.findUnique({
    where: { id: paymentId },
    include: { request: { include: { user: true } } },
  });
  if (!payment || payment.status === "PAID" || !payment.transactionId) return payment;
  try {
    const response = await fetch(
      `${benixpayBase()}/api/v1/benixpay/checkout/${encodeURIComponent(payment.transactionId)}`
    );
    const data = await response.json().catch(() => ({}));
    if (!response.ok) return payment;
    const checkout = data.checkout || data.data || data;
    const status = String(checkout.status || checkout.payment_status || data.status || "").toLowerCase();
    const paidStatuses = ["successful", "success", "paid", "completed", "confirmed"];
    const failedStatuses = ["failed", "cancelled", "canceled", "declined"];
    if (!paidStatuses.includes(status) && !failedStatuses.includes(status)) return payment;
    if (failedStatuses.includes(status)) {
      return db.payment.update({
        where: { id: payment.id },
        data: {
          status: status === "cancelled" || status === "canceled" ? "CANCELLED" : "FAILED",
        },
      });
    }
    await db.payment.update({
      where: { id: payment.id },
      data: { status: "PAID", paidAt: new Date(), method: checkout.payment_method || payment.method || null },
    });
    const invoiceData = { invoicePaidAt: new Date() };
    if (!payment.request.invoiceToken) {
      invoiceData.invoiceNumber = await newInvoiceNumber();
      invoiceData.invoiceToken = crypto.randomBytes(24).toString("hex");
      invoiceData.invoiceIssuedAt = new Date();
    }
    const paidRequest = await db.serviceRequest.update({
      where: { id: payment.requestId },
      data: invoiceData,
      include: { user: true },
    });
    await db.activity.create({
      data: {
        requestId: payment.requestId,
        title: "Payment received",
        message: `Payment of ${money(payment.amount)} was confirmed through BenixPay. Thank you.`,
      },
    });
    await notifyUser(
      payment.userId,
      "PAYMENT",
      "Payment received",
      `We received ${money(payment.amount)} for ${payment.request.reference}.`,
      payment.requestId
    );
    sendInvoiceEmail(paidRequest, paidRequest.user, { paid: true, origin: appOrigin(req) }).catch((err) =>
      console.error("reconcile invoice email failed", err.message)
    );
    return db.payment.findUnique({ where: { id: payment.id } });
  } catch (err) {
    console.error("payment reconcile failed", err.message);
    return payment;
  }
}

async function buildMonthlyReport() {
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const end = new Date(now.getFullYear(), now.getMonth(), 1);
  const [newUsers, newRequests, completed, paidAgg, paidCount, pendingCount, groupedServices, monthRequests] = await Promise.all([
    db.user.count({ where: { createdAt: { gte: start, lt: end } } }),
    db.serviceRequest.count({ where: { createdAt: { gte: start, lt: end } } }),
    db.serviceRequest.count({ where: { status: "COMPLETED", updatedAt: { gte: start, lt: end } } }),
    db.payment.aggregate({ where: { status: "PAID", paidAt: { gte: start, lt: end } }, _sum: { amount: true } }),
    db.payment.count({ where: { status: "PAID", paidAt: { gte: start, lt: end } } }),
    db.payment.count({ where: { status: "PENDING" } }),
    db.serviceRequest.groupBy({
      by: ["serviceName"],
      where: { createdAt: { gte: start, lt: end } },
      _count: { _all: true },
    }),
    db.serviceRequest.findMany({
      where: { createdAt: { gte: start, lt: end }, status: { not: "CANCELLED" } },
      select: { agreedPrice: true, cataloguePrice: true },
    }),
  ]);
  const topServices = [...groupedServices]
    .sort((a, b) => b._count._all - a._count._all)
    .slice(0, 5);
  const label = start.toLocaleString("en-US", { month: "long", year: "numeric" });
  const orderValue = (row) => row.agreedPrice ?? row.cataloguePrice ?? 0;
  const revenue = monthRequests.reduce((sum, row) => sum + orderValue(row), 0);
  const collected = paidAgg._sum.amount || 0;
  const text = [
    `NebeluRw monthly report — ${label}`,
    `New users: ${newUsers}`,
    `New requests: ${newRequests}`,
    `Completed requests: ${completed}`,
    `Order value (agreed): ${rwf(revenue)}`,
    `Collected payments: ${paidCount} (${rwf(collected)})`,
    `Pending payments: ${pendingCount}`,
    topServices.length ? `Top services:\n${topServices.map((s) => `- ${s.serviceName}: ${s._count._all}`).join("\n")}` : "",
  ]
    .filter(Boolean)
    .join("\n");
  return { label, newUsers, newRequests, completed, revenue, collected, paidCount, pendingCount, topServices, text };
}

function monthlyReportHtml(report, settings) {
  const rows = [
    ["New users", report.newUsers],
    ["New requests", report.newRequests],
    ["Completed requests", report.completed],
    ["Order value (agreed)", rwf(report.revenue)],
    ["Collected (paid)", rwf(report.collected)],
    ["Pending payments", report.pendingCount],
  ];
  const rowsHtml = rows
    .map(
      ([label, value]) =>
        `<tr><td style="padding:8px 0;color:#73869a;font-size:13px;">${escapeHtml(label)}</td><td style="padding:8px 0;color:#172b42;font-size:15px;font-weight:800;text-align:right;">${escapeHtml(
          value
        )}</td></tr>`
    )
    .join("");
  const topHtml = report.topServices.length
    ? `<h2 style="margin:22px 0 8px;font-size:15px;color:#102a4c;">Top services</h2><table role="presentation" width="100%" cellpadding="0" cellspacing="0">${report.topServices
        .map(
          (s) =>
            `<tr><td style="padding:6px 0;font-size:13px;color:#31516f;">${escapeHtml(
              s.serviceName
            )}</td><td style="padding:6px 0;font-size:13px;font-weight:700;text-align:right;">${s._count._all}</td></tr>`
        )
        .join("")}</table>`
    : "";
  return emailLayout(
    `Monthly report — ${report.label}`,
    `<p style="margin:0 0 16px;font-size:14px;line-height:1.6;">Here is what happened in your app last month.</p><table role="presentation" width="100%" cellpadding="0" cellspacing="0">${rowsHtml}</table>${topHtml}`,
    settings
  );
}

async function notifyAdmin(type, title, message, link) {
  try {
    await db.notification.create({ data: { role: "ADMIN", type, title, message, link: link || null } });
  } catch (err) {
    console.error("admin notification failed", err.message);
  }
}

async function notifyUser(userId, type, title, message, link) {
  try {
    await db.notification.create({ data: { userId, type, title, message, link: link || null } });
  } catch (err) {
    console.error("user notification failed", err.message);
  }
}

async function sendOtp(to, code, purpose) {
  const texts = {
    SIGNUP: `Your NebeluRw verification code is ${code}. Use it to finish creating your account. It expires in ${OTP_TTL_MINUTES} minutes.`,
    RESET: `Your NebeluRw password reset code is ${code}. It expires in ${OTP_TTL_MINUTES} minutes. If this was not you, ignore this email.`,
    LOGIN: `Your NebeluRw login code is ${code}. It expires in ${OTP_TTL_MINUTES} minutes. Do not share it.`,
  };
  const subjects = {
    SIGNUP: "NebeluRw verification code",
    RESET: "NebeluRw password reset code",
    LOGIN: "NebeluRw login code",
  };
  return sendEmail(to, subjects[purpose] || subjects.LOGIN, texts[purpose] || texts.LOGIN);
}

async function issueDevice(user, req, remember) {
  if (!remember) return null;
  await db.trustedDevice.deleteMany({ where: { userId: user.id, expiresAt: { lt: new Date() } } });
  const token = crypto.randomBytes(32).toString("hex");
  await db.trustedDevice.create({
    data: {
      userId: user.id,
      tokenHash: sha256(token),
      userAgent: String(req.headers["user-agent"] || "").slice(0, 500) || null,
      expiresAt: new Date(Date.now() + DEVICE_TTL_DAYS * 86400000),
    },
  });
  return token;
}

async function createOtp(email, purpose) {
  const recent = await db.otpCode.count({
    where: { email, createdAt: { gt: new Date(Date.now() - 15 * 60 * 1000) } },
  });
  if (recent >= 5) {
    const error = new Error("Too many codes. Try again later.");
    error.status = 429;
    throw error;
  }
  const code = String(crypto.randomInt(100000, 999999));
  await db.otpCode.deleteMany({ where: { email } });
  await db.otpCode.create({
    data: {
      email,
      purpose,
      codeHash: sha256(code),
      expiresAt: new Date(Date.now() + OTP_TTL_MINUTES * 60000),
    },
  });
  return code;
}

async function consumeOtp(email, code, purpose) {
  const row = await db.otpCode.findFirst({
    where: purpose ? { email, purpose } : { email },
    orderBy: { createdAt: "desc" },
  });
  if (!row || row.expiresAt < new Date() || row.attempts >= 5) {
    return { ok: false, error: "Code expired. Request another." };
  }
  if (!safeEqual(sha256(code), row.codeHash)) {
    await db.otpCode.update({ where: { id: row.id }, data: { attempts: { increment: 1 } } });
    return { ok: false, error: "Incorrect code." };
  }
  await db.otpCode.deleteMany({ where: { email } });
  return { ok: true };
}

async function auth(req, res, next) {
  try {
    const token = String(req.headers.authorization || "").replace(/^Bearer /, "");
    const payload = jwt.verify(token, process.env.JWT_SECRET);
    const user = await db.user.findUnique({ where: { id: payload.sub } });
    if (!user) throw new Error();
    if (!user.active) return res.status(403).json({ error: "This account is disabled." });
    req.user = user;
    req.admin = isAdminEmail(user.email);
    next();
  } catch {
    return res.status(401).json({ error: "Please sign in again." });
  }
}

const admin = (req, res, next) =>
  req.admin ? next() : res.status(403).json({ error: "Admin access required." });

app.get("/api/health", (_, res) =>
  res.json({
    ok: true,
    config: {
      benixpay: !!process.env.BENIXPAY_SECRET_KEY,
      benixpayMode: process.env.BENIXPAY_SECRET_KEY
        ? process.env.BENIXPAY_SECRET_KEY.startsWith("bp_test_")
          ? "sandbox"
          : "live"
        : null,
      benixpayWebhook: !!process.env.BENIXPAY_WEBHOOK_SECRET,
      resend: !!(process.env.RESEND_API_KEY && process.env.RESEND_FROM),
    },
  })
);
app.get("/api/invoices/:token", async (req, res) => {
  try {
    const request = await db.serviceRequest.findUnique({
      where: { invoiceToken: req.params.token },
      include: { user: true, payments: { orderBy: { createdAt: "desc" } } },
    });
    if (!request) return res.status(404).type("html").send("<h1>Invoice not found</h1>");
    const settings = await getSettings();
    res.type("html").send(invoicePageHtml(request, settings, isInvoicePaid(request)));
  } catch (err) {
    console.error(err);
    res.status(500).type("html").send("<h1>Could not load invoice</h1>");
  }
});

app.get("/api/catalogue", async (_, res) => {
  try {
    const categories = await db.serviceCategory.findMany({
      where: { active: true },
      orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
      include: {
        services: {
          where: { active: true },
          orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
          select: {
            id: true,
            slug: true,
            name: true,
            description: true,
            price: true,
            pricingType: true,
            priceUnit: true,
            deliveryDays: true,
            imageUrl: true,
          },
        },
      },
    });
    res.json({ categories });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Could not load the service catalogue." });
  }
});

/* ------------------------------ BenixPay --------------------------------- */

app.post("/api/webhooks/benixpay", async (req, res) => {
  try {
    if (!process.env.BENIXPAY_WEBHOOK_SECRET) {
      console.error("BenixPay webhook received but BENIXPAY_WEBHOOK_SECRET is not set");
      return res.status(503).json({ error: "Webhook is not configured." });
    }
    if (!verifyBenixSignature(req)) return res.status(401).json({ error: "Invalid signature." });

    const event = req.body || {};
    const type = String(event.event || event.type || "");
    const data = event.data || {};
    const reference = String(data.order_reference || "");
    if (!reference) return res.json({ received: true, ignored: true });

    const payment = await db.payment.findUnique({
      where: { reference },
      include: { request: { include: { user: true } } },
    });
    if (!payment) return res.json({ received: true, unknown: true });
    if (payment.status === "PAID") return res.json({ received: true, duplicate: true });

    if (type === "payment.successful") {
      await db.payment.update({
        where: { id: payment.id },
        data: {
          status: "PAID",
          transactionId: data.transaction_id || payment.transactionId,
          method: data.payment_method || data.payment_type || data.method || payment.method || null,
          paidAt: new Date(),
        },
      });
      await db.activity.create({
        data: {
          requestId: payment.requestId,
          title: "Payment received",
          message: `Payment of ${money(payment.amount)} was received through BenixPay. Thank you.`,
        },
      });
      const invoiceData = { invoicePaidAt: new Date() };
      if (!payment.request.invoiceToken) {
        invoiceData.invoiceNumber = await newInvoiceNumber();
        invoiceData.invoiceToken = crypto.randomBytes(24).toString("hex");
        invoiceData.invoiceIssuedAt = new Date();
      }
      const paidInvoice = await db.serviceRequest.update({
        where: { id: payment.requestId },
        data: invoiceData,
        include: { user: true },
      });
      await notifyUser(
        payment.userId,
        "PAYMENT",
        "Payment received",
        `We received ${money(payment.amount)} for ${payment.request.reference}.`,
        payment.requestId
      );
      sendInvoiceEmail(paidInvoice, paidInvoice.user, { paid: true, origin: appOrigin(req) }).catch((err) =>
        console.error("paid invoice email failed", err.message)
      );
      sendEmail(
        ADMIN_EMAIL,
        "NebeluRw payment received",
        `${payment.request.reference}: ${money(payment.amount)} paid through BenixPay (${payment.reference}).`
      ).catch((err) => console.error("payment admin email failed", err.message));
    } else if (type === "payment.failed" || type === "payment.cancelled") {
      await db.payment.update({
        where: { id: payment.id },
        data: {
          status: type === "payment.cancelled" ? "CANCELLED" : "FAILED",
          transactionId: data.transaction_id || payment.transactionId,
        },
      });
      await db.activity.create({
        data: {
          requestId: payment.requestId,
          title: "Payment not completed",
          message: `The BenixPay payment for ${money(payment.amount)} was not completed. You can try again.`,
        },
      });
    }

    res.json({ received: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Webhook processing failed." });
  }
});

/* ----------------------------- Authentication ----------------------------- */

app.post("/api/auth/register", async (req, res) => {
  try {
    const email = norm(req.body.email);
    const password = String(req.body.password || "");
    if (!isEmail(email)) return res.status(400).json({ error: "Enter a valid email." });
    if (password.length < 8) return res.status(400).json({ error: "Password must be at least 8 characters." });
    const existing = await db.user.findUnique({ where: { email } });
    if (existing && existing.passwordHash) {
      return res.status(409).json({ error: "An account with this email already exists. Sign in instead." });
    }
    const code = await createOtp(email, "SIGNUP");
    await sendOtp(email, code, "SIGNUP");
    res.json({ ok: true, email });
  } catch (err) {
    console.error(err);
    if (err.status === 429) return res.status(429).json({ error: err.message });
    res.status(503).json({ error: "Email delivery failed. Please try later." });
  }
});

app.post("/api/auth/verify-email", async (req, res) => {
  try {
    const email = norm(req.body.email);
    const code = String(req.body.code || "").trim();
    const password = String(req.body.password || "");
    const name = String(req.body.name || "").trim() || null;
    if (password.length < 8) return res.status(400).json({ error: "Password must be at least 8 characters." });
    if (!isEmail(email)) return res.status(400).json({ error: "Enter a valid email." });
    const result = await consumeOtp(email, code, "SIGNUP");
    if (!result.ok) return res.status(400).json({ error: result.error });

    let user = await db.user.findUnique({ where: { email } });
    if (user && !user.active) return res.status(403).json({ error: "This account is disabled." });
    if (!user) {
      user = await db.user.create({
        data: {
          email,
          name,
          passwordHash: await bcrypt.hash(password, 10),
          passwordSetAt: new Date(),
          emailVerifiedAt: new Date(),
        },
      });
    } else {
      const data = {};
      if (name && !user.name) data.name = name;
      if (!user.emailVerifiedAt) data.emailVerifiedAt = new Date();
      if (!user.passwordHash) {
        data.passwordHash = await bcrypt.hash(password, 10);
        data.passwordSetAt = new Date();
      }
      if (Object.keys(data).length) user = await db.user.update({ where: { id: user.id }, data });
    }

    const deviceToken = await issueDevice(user, req, true);
    res.json({ token: signToken(user, true), deviceToken, user: publicUser(user) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Could not verify the code. Please try again." });
  }
});

app.post("/api/auth/login", async (req, res) => {
  try {
    const email = norm(req.body.email);
    const password = String(req.body.password || "");
    if (!isEmail(email) || !password) return res.status(400).json({ error: "Enter your email and password." });
    const user = await db.user.findUnique({ where: { email } });
    if (!user || !user.passwordHash) {
      if (user) {
        return res.status(409).json({
          error: "This account has no password yet. Use the email code once to set one.",
          code: "NO_PASSWORD",
        });
      }
      return res.status(401).json({ error: "Incorrect email or password." });
    }
    if (!user.active) return res.status(403).json({ error: "This account has been disabled. Contact NebeluRw." });
    const valid = await bcrypt.compare(password, user.passwordHash);
    if (!valid) return res.status(401).json({ error: "Incorrect email or password." });
    const remember = req.body.rememberDevice !== false;
    const deviceToken = await issueDevice(user, req, remember);
    res.json({ token: signToken(user, remember), deviceToken, user: publicUser(user) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Could not sign you in. Please try again." });
  }
});

app.post("/api/auth/request-otp", async (req, res) => {
  try {
    const email = norm(req.body.email);
    const requested = String(req.body.purpose || "LOGIN").toUpperCase();
    const purpose = ["LOGIN", "SIGNUP", "RESET"].includes(requested) ? requested : "LOGIN";
    if (!isEmail(email)) return res.status(400).json({ error: "Enter a valid email." });
    const code = await createOtp(email, purpose);
    await sendOtp(email, code, purpose);
    res.json({ ok: true, email });
  } catch (err) {
    console.error(err);
    if (err.status === 429) return res.status(429).json({ error: err.message });
    res.status(503).json({ error: "Email delivery failed. Please try later." });
  }
});

app.post("/api/auth/verify-otp", async (req, res) => {
  try {
    const email = norm(req.body.email);
    const code = String(req.body.code || "").trim();
    const password = String(req.body.password || "");
    const name = String(req.body.name || "").trim() || null;
    if (!isEmail(email)) return res.status(400).json({ error: "Enter a valid email." });
    const result = await consumeOtp(email, code, null);
    if (!result.ok) return res.status(400).json({ error: result.error });

    let user = await db.user.findUnique({ where: { email } });
    if (user && !user.active) return res.status(403).json({ error: "This account is disabled." });
    if (!user) {
      user = await db.user.create({
        data: {
          email,
          name,
          passwordHash: password.length >= 8 ? await bcrypt.hash(password, 10) : null,
          passwordSetAt: password.length >= 8 ? new Date() : null,
          emailVerifiedAt: new Date(),
        },
      });
    } else {
      const data = {};
      if (name && !user.name) data.name = name;
      if (!user.emailVerifiedAt) data.emailVerifiedAt = new Date();
      if (!user.passwordHash && password.length >= 8) {
        data.passwordHash = await bcrypt.hash(password, 10);
        data.passwordSetAt = new Date();
      }
      if (Object.keys(data).length) user = await db.user.update({ where: { id: user.id }, data });
    }

    const deviceToken = await issueDevice(user, req, true);
    res.json({ token: signToken(user, true), deviceToken, user: publicUser(user) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Could not verify the code. Please try again." });
  }
});

app.post("/api/auth/reset-password", async (req, res) => {
  try {
    const email = norm(req.body.email);
    const code = String(req.body.code || "").trim();
    const password = String(req.body.password || "");
    if (password.length < 8) return res.status(400).json({ error: "Password must be at least 8 characters." });
    const result = await consumeOtp(email, code, "RESET");
    if (!result.ok) return res.status(400).json({ error: result.error });
    const user = await db.user.findUnique({ where: { email } });
    if (!user) return res.status(404).json({ error: "No account was found for this email." });
    const updated = await db.user.update({
      where: { id: user.id },
      data: {
        passwordHash: await bcrypt.hash(password, 10),
        passwordSetAt: new Date(),
        emailVerifiedAt: user.emailVerifiedAt || new Date(),
      },
    });
    await db.trustedDevice.deleteMany({ where: { userId: user.id } });
    const deviceToken = await issueDevice(updated, req, true);
    res.json({ token: signToken(updated, true), deviceToken, user: publicUser(updated) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Could not reset the password. Please try again." });
  }
});

app.post("/api/auth/device", async (req, res) => {
  try {
    const token = String(req.body.deviceToken || "");
    if (!token) return res.status(401).json({ error: "Device not recognized." });
    const row = await db.trustedDevice.findUnique({
      where: { tokenHash: sha256(token) },
      include: { user: true },
    });
    if (!row || row.expiresAt < new Date()) {
      if (row) await db.trustedDevice.delete({ where: { id: row.id } }).catch(() => {});
      return res.status(401).json({ error: "This device session expired. Please sign in." });
    }
    // Keep the same device token (rotation would race across open tabs) and
    // simply extend its lifetime on each successful restore.
    await db.trustedDevice.update({
      where: { id: row.id },
      data: {
        lastUsedAt: new Date(),
        expiresAt: new Date(Date.now() + DEVICE_TTL_DAYS * 86400000),
        userAgent: String(req.headers["user-agent"] || "").slice(0, 500) || row.userAgent,
      },
    });
    res.json({ token: signToken(row.user, true), deviceToken: token, user: publicUser(row.user) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Could not restore this device." });
  }
});

app.post("/api/auth/logout", async (req, res) => {
  try {
    const token = String(req.body.deviceToken || "");
    if (token) await db.trustedDevice.deleteMany({ where: { tokenHash: sha256(token) } });
    res.json({ ok: true });
  } catch {
    res.json({ ok: true });
  }
});

app.post("/api/auth/change-password", auth, async (req, res) => {
  try {
    const current = String(req.body.currentPassword || "");
    const next = String(req.body.newPassword || "");
    if (next.length < 8) return res.status(400).json({ error: "New password must be at least 8 characters." });
    if (!req.user.passwordHash || !(await bcrypt.compare(current, req.user.passwordHash))) {
      return res.status(400).json({ error: "Current password is incorrect." });
    }
    await db.user.update({
      where: { id: req.user.id },
      data: { passwordHash: await bcrypt.hash(next, 10), passwordSetAt: new Date() },
    });
    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Could not update the password." });
  }
});

app.get("/api/me", auth, (req, res) => res.json(publicUser(req.user)));

app.get("/api/notifications", auth, async (req, res) => {
  try {
    const where = req.admin ? { role: "ADMIN" } : { userId: req.user.id };
    const [notifications, unread] = await Promise.all([
      db.notification.findMany({ where, orderBy: { createdAt: "desc" }, take: 50 }),
      db.notification.count({ where: { ...where, read: false } }),
    ]);
    res.json({ notifications, unread });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Could not load notifications." });
  }
});

app.post("/api/notifications/read-all", auth, async (req, res) => {
  try {
    const where = req.admin ? { role: "ADMIN" } : { userId: req.user.id };
    await db.notification.updateMany({ where: { ...where, read: false }, data: { read: true } });
    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Could not update notifications." });
  }
});

/* ------------------------------- Requests -------------------------------- */

app.get("/api/requests", auth, async (req, res) => {
  try {
    res.json(
      await db.serviceRequest.findMany({
        where: req.admin ? {} : { userId: req.user.id },
        include: {
          activities: { orderBy: { createdAt: "asc" } },
          negotiations: { orderBy: { createdAt: "desc" } },
          payments: { orderBy: { createdAt: "desc" } },
          user: { select: { email: true } },
        },
        orderBy: { createdAt: "desc" },
      })
    );
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Could not load requests." });
  }
});

app.post("/api/requests", auth, async (req, res) => {
  try {
    const body = req.body;
    let service = null;
    if (body.serviceId) {
      service = await db.service.findUnique({
        where: { id: String(body.serviceId) },
        include: { category: true },
      });
    }
    if (!service && body.serviceName) {
      service = await db.service.findFirst({
        where: { name: String(body.serviceName), category: { name: String(body.serviceGroup || "") } },
        include: { category: true },
      });
    }
    if (!service || !service.active) {
      return res.status(400).json({ error: "Choose an available service from the catalogue." });
    }
    if (String(body.description || "").trim().length < 10) {
      return res.status(400).json({ error: "Describe your project in at least 10 characters." });
    }
    const whatsapp = String(body.whatsapp || "").replace(/[^\d+]/g, "");
    if (!/^\+?\d{9,15}$/.test(whatsapp)) {
      return res.status(400).json({ error: "Enter a valid WhatsApp number." });
    }
    const created = await db.serviceRequest.create({
      data: {
        reference: ref(),
        userId: req.user.id,
        serviceId: service.id,
        serviceGroup: service.category.name,
        serviceName: service.name,
        cataloguePrice: service.price ?? 0,
        description: body.description,
        whatsapp,
        invoiceNumber: await newInvoiceNumber(),
        invoiceToken: crypto.randomBytes(24).toString("hex"),
        invoiceIssuedAt: new Date(),
        activities: {
          create: { title: "Request submitted", message: "Your request has been received by NebeluRw." },
        },
      },
    });
    sendInvoiceEmail(created, req.user, { paid: false, origin: appOrigin(req) }).catch((err) =>
      console.error("invoice email failed", err.message)
    );
    await notifyAdmin(
      "REQUEST_SUBMITTED",
      "New service request",
      `${created.reference}: ${service.name} from ${req.user.email} (${whatsapp}).`,
      created.id
    );
    if (ADMIN_EMAIL) {
      sendEmail(
        ADMIN_EMAIL,
        `New NebeluRw service request ${created.reference}`,
        `Client: ${req.user.email}\nWhatsApp: ${whatsapp}\nService: ${service.name} (${service.category.name})\nCatalogue price: ${
          service.price ? money(service.price) : "Request a quotation"
        }\n\n${String(body.description).trim()}\n\nOpen the admin dashboard to review this request.`
      ).catch((err) => console.error("admin request email failed", err.message));
    }
    res.status(201).json(created);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Could not submit the request." });
  }
});

app.post("/api/requests/:id/pay", auth, async (req, res) => {
  try {
    if (!process.env.BENIXPAY_SECRET_KEY) {
      return res.status(503).json({ error: "BenixPay is not configured yet. Please contact NebeluRw." });
    }
    const request = await db.serviceRequest.findUnique({ where: { id: req.params.id } });
    if (!request) return res.status(404).json({ error: "Request not found." });
    if (request.userId !== req.user.id) {
      return res.status(403).json({ error: "You can only pay for your own requests." });
    }
    const amount = Math.round(request.agreedPrice ?? request.cataloguePrice);
    if (!(amount > 0)) {
      return res.status(400).json({ error: "This request is awaiting a quotation. Payment is not available yet." });
    }

    const pending = await db.payment.findFirst({
      where: { requestId: request.id, status: "PENDING", createdAt: { gt: new Date(Date.now() - 30 * 60000) } },
      orderBy: { createdAt: "desc" },
    });
    if (pending?.checkoutUrl) {
      return res.json({
        checkout_url: pending.checkoutUrl,
        reference: pending.reference,
        status: pending.status,
        amount: pending.amount,
        reused: true,
      });
    }

    const phone = String(req.body.phone || "").replace(/[^\d+]/g, "");
    if (!/^\+?\d{9,15}$/.test(phone)) {
      return res.status(400).json({ error: "Enter a valid mobile money phone number." });
    }

    const reference = `${request.reference}-${crypto.randomBytes(2).toString("hex").toUpperCase()}`;
    const base = (process.env.BENIXPAY_BASE_URL || "https://www.benix.space").replace(/\/$/, "");
    const redirectUrl = `${appOrigin(req)}/api/payments/return?ref=${encodeURIComponent(reference)}`;

    const response = await fetch(`${base}/api/v1/benixpay/checkout`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.BENIXPAY_SECRET_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        order_reference: reference,
        amount,
        currency: "RWF",
        customer_email: req.user.email,
        customer_phone: phone,
        redirect_url: redirectUrl,
      }),
    });
    const data = await response.json().catch(() => ({}));
    console.log("BenixPay checkout response", {
      order_reference: reference,
      requested_amount: amount,
      requested_currency: "RWF",
      returned_amount: data.amount,
      returned_currency: data.currency,
      returned_charged_amount: data.customer_charged_amount,
      mode: data.mode,
    });
    if (!response.ok || !data.checkout_url) {
      console.error("BenixPay checkout failed", response.status, data);
      return res
        .status(502)
        .json({ error: data.error || data.message || "Could not start the BenixPay checkout." });
    }

    const checkoutId =
      data.transaction_id ||
      (() => {
        try {
          return new URL(data.checkout_url).pathname.split("/").filter(Boolean).pop() || null;
        } catch {
          return null;
        }
      })();
    const payment = await db.payment.create({
      data: {
        requestId: request.id,
        userId: req.user.id,
        reference,
        transactionId: checkoutId,
        amount,
        currency: data.currency || "RWF",
        status: "PENDING",
        mode: data.mode || null,
        checkoutUrl: data.checkout_url,
        phone,
      },
    });
    res.status(201).json({
      checkout_url: payment.checkoutUrl,
      reference: payment.reference,
      status: payment.status,
      amount: payment.amount,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Could not start the payment. Please try again." });
  }
});

app.get("/api/payments/return", async (req, res) => {
  const reference = String(req.query.ref || "");
  if (reference) {
    try {
      const payment = await db.payment.findUnique({ where: { reference } });
      if (payment) await reconcilePayment(payment.id, req);
    } catch (err) {
      console.error("payment return reconcile failed", err.message);
    }
  }
  res.redirect(302, `/?payment=success&ref=${encodeURIComponent(reference)}`);
});

app.post("/api/payments/refresh", auth, async (req, res) => {
  try {
    const reference = String(req.body.reference || "");
    let payment = null;
    if (reference) {
      payment = await db.payment.findUnique({ where: { reference } });
      if (payment && !req.admin && payment.userId !== req.user.id) payment = null;
    } else {
      payment = await db.payment.findFirst({
        where: req.admin ? { status: "PENDING" } : { status: "PENDING", userId: req.user.id },
        orderBy: { createdAt: "desc" },
      });
    }
    if (!payment) return res.status(404).json({ error: "No pending payment found." });
    const updated = await reconcilePayment(payment.id, req);
    res.json({
      status: updated?.status || payment.status,
      requestId: updated?.requestId || payment.requestId,
      reference: payment.reference,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Could not refresh the payment." });
  }
});

app.post("/api/requests/:id/payment/refresh", auth, async (req, res) => {
  try {
    const request = await db.serviceRequest.findUnique({ where: { id: req.params.id } });
    if (!request || (!req.admin && request.userId !== req.user.id)) {
      return res.status(404).json({ error: "Request not found." });
    }
    const payment = await db.payment.findFirst({
      where: { requestId: request.id },
      orderBy: { createdAt: "desc" },
    });
    if (!payment) return res.status(404).json({ error: "No payment for this request." });
    const updated = await reconcilePayment(payment.id, req);
    res.json({ status: updated?.status || payment.status });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Could not refresh the payment." });
  }
});

app.post("/api/requests/:id/negotiate", auth, async (req, res) => {
  try {
    const body = req.body;
    const request = await db.serviceRequest.findUnique({ where: { id: req.params.id }, include: { user: true } });
    if (!request || (!req.admin && request.userId !== req.user.id)) {
      return res.status(404).json({ error: "Request not found" });
    }
    if (!(+body.proposed > 0) || String(body.reason || "").length < 5) {
      return res.status(400).json({ error: "Enter proposed price and reason." });
    }
    const negotiation = await db.priceNegotiation.create({
      data: { requestId: request.id, proposed: +body.proposed, reason: body.reason },
    });
    await db.activity.create({
      data: {
        requestId: request.id,
        title: "Price proposal submitted",
        message: `Client proposed ${money(body.proposed)}. Awaiting review.`,
      },
    });
    sendEmail(
      ADMIN_EMAIL,
      "New NebeluRw price proposal",
      `${request.reference}: proposed ${money(body.proposed)}. Review in admin dashboard.`
    ).catch((err) => console.error("negotiation email failed", err.message));
    res.status(201).json(negotiation);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Could not submit the proposal." });
  }
});

app.post("/api/admin/negotiations/:id/decision", auth, admin, async (req, res) => {
  try {
    const negotiation = await db.priceNegotiation.findUnique({
      where: { id: req.params.id },
      include: { request: { include: { user: true } } },
    });
    if (!negotiation) return res.status(404).json({ error: "Proposal not found" });
    const { decision, approvedAmount, adminNote = "" } = req.body;
    if (!["APPROVED", "DECLINED"].includes(decision) || (decision === "APPROVED" && !(+approvedAmount > 0))) {
      return res.status(400).json({ error: "Set a valid approved amount." });
    }
    const updated = await db.priceNegotiation.update({
      where: { id: negotiation.id },
      data: { decision, approvedAmount: decision === "APPROVED" ? +approvedAmount : null, adminNote },
    });
    if (decision === "APPROVED") {
      await db.serviceRequest.update({
        where: { id: negotiation.requestId },
        data: { agreedPrice: +approvedAmount, decisionNote: adminNote },
      });
    }
    await db.activity.create({
      data: {
        requestId: negotiation.requestId,
        title: `Price proposal ${decision.toLowerCase()}`,
        message:
          decision === "APPROVED"
            ? `Approved amount: ${money(approvedAmount)}. ${adminNote}`
            : `Proposal declined. ${adminNote}`,
      },
    });
    const decisionText =
      decision === "APPROVED"
        ? `Your proposal was approved at ${money(approvedAmount)}.`
        : `Your proposal was declined. ${adminNote}`;
    await notifyUser(
      negotiation.request.userId,
      "NEGOTIATION",
      "Price proposal updated",
      decisionText,
      negotiation.requestId
    );
    sendEmail(
      negotiation.request.user.email,
      "NebeluRw price proposal update",
      decisionText,
      emailLayout(
        "Price proposal update",
        `<p style="margin:0 0 12px;font-size:14px;line-height:1.6;">Your price proposal for ${escapeHtml(
          negotiation.request.reference
        )} was ${decision === "APPROVED" ? "approved" : "declined"}.</p><p style="margin:0;font-size:14px;line-height:1.6;">${escapeHtml(
          decisionText
        )}</p>`
      )
    ).catch((err) => console.error("decision email failed", err.message));
    res.json(updated);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Could not save the decision." });
  }
});

app.patch("/api/admin/requests/:id", auth, admin, async (req, res) => {
  try {
    const body = req.body;
    const valid = [
      "SUBMITTED",
      "UNDER_REVIEW",
      "QUOTATION_SENT",
      "APPROVED",
      "IN_PROGRESS",
      "WAITING_FOR_CLIENT",
      "COMPLETED",
      "CANCELLED",
    ];
    if (body.status && !valid.includes(body.status)) return res.status(400).json({ error: "Invalid status" });
    const existing = await db.serviceRequest.findUnique({
      where: { id: req.params.id },
      include: { user: true },
    });
    if (!existing) return res.status(404).json({ error: "Request not found" });
    const data = {};
    ["status", "agreedPrice", "decisionNote", "reportUrl", "reportTitle"].forEach((key) => {
      if (body[key] !== undefined) data[key] = body[key] || null;
    });
    const updated = await db.serviceRequest.update({ where: { id: existing.id }, data });
    if (body.updateTitle && body.updateMessage) {
      await db.activity.create({
        data: {
          requestId: existing.id,
          status: body.status || existing.status,
          title: body.updateTitle,
          message: body.updateMessage,
          imageUrl: body.imageUrl || null,
        },
      });
    } else if (body.status) {
      await db.activity.create({
        data: {
          requestId: existing.id,
          status: body.status,
          title: "Status updated",
          message: `Service status: ${body.status.replaceAll("_", " ").toLowerCase()}.`,
        },
      });
    }
    await notifyUser(
      existing.userId,
      "REQUEST_UPDATE",
      body.updateTitle || "Project update",
      `${existing.reference}: ${body.updateMessage || "Your request was updated."}`,
      existing.id
    );
    sendEmail(
      existing.user.email,
      `NebeluRw project update ${existing.reference}`,
      updateEmailText(existing, updated, body),
      updateEmailHtml(existing, updated, body)
    ).catch((err) => console.error("status email failed", err.message));
    res.json(updated);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Could not update the request." });
  }
});

/* --------------------------- Catalogue admin ----------------------------- */

app.get("/api/admin/catalogue", auth, admin, async (req, res) => {
  try {
    const categories = await db.serviceCategory.findMany({
      orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
      include: { services: { orderBy: [{ sortOrder: "asc" }, { name: "asc" }] } },
    });
    res.json({ categories });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Could not load the catalogue." });
  }
});

app.post("/api/admin/categories", auth, admin, async (req, res) => {
  try {
    const name = String(req.body.name || "").trim();
    if (!name) return res.status(400).json({ error: "Category name is required." });
    const category = await db.serviceCategory.create({
      data: {
        name,
        slug: await uniqueCategorySlug(name),
        description: String(req.body.description || "").trim() || null,
        sortOrder: optionalInt(req.body.sortOrder) ?? 0,
        active: req.body.active !== false,
      },
    });
    res.status(201).json(category);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Could not create the category." });
  }
});

app.patch("/api/admin/categories/:id", auth, admin, async (req, res) => {
  try {
    const data = {};
    if (req.body.name !== undefined) {
      const name = String(req.body.name).trim();
      if (!name) return res.status(400).json({ error: "Category name is required." });
      data.name = name;
    }
    if (req.body.description !== undefined) data.description = String(req.body.description || "").trim() || null;
    if (req.body.sortOrder !== undefined) data.sortOrder = optionalInt(req.body.sortOrder) ?? 0;
    if (req.body.active !== undefined) data.active = !!req.body.active;
    const category = await db.serviceCategory.update({ where: { id: req.params.id }, data });
    res.json(category);
  } catch (err) {
    console.error(err);
    if (err.code === "P2025") return res.status(404).json({ error: "Category not found." });
    res.status(500).json({ error: "Could not update the category." });
  }
});

app.delete("/api/admin/categories/:id", auth, admin, async (req, res) => {
  try {
    await db.serviceCategory.delete({ where: { id: req.params.id } });
    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    if (err.code === "P2025") return res.status(404).json({ error: "Category not found." });
    res.status(500).json({ error: "Could not delete the category." });
  }
});

app.post("/api/admin/services", auth, admin, async (req, res) => {
  try {
    const categoryId = String(req.body.categoryId || "");
    const category = await db.serviceCategory.findUnique({ where: { id: categoryId } });
    if (!category) return res.status(400).json({ error: "Choose a valid category." });
    const name = String(req.body.name || "").trim();
    if (!name) return res.status(400).json({ error: "Service name is required." });
    const pricing = normalizePricing(req.body);
    if (!pricing) return res.status(400).json({ error: "Enter a price or choose custom quotation." });
    const service = await db.service.create({
      data: {
        categoryId,
        slug: await uniqueServiceSlug(categoryId, name),
        name,
        description: String(req.body.description || "").trim() || null,
        price: pricing.price,
        pricingType: pricing.pricingType,
        priceUnit: pricing.priceUnit,
        deliveryDays: optionalInt(req.body.deliveryDays),
        imageUrl: String(req.body.imageUrl || "").trim() || null,
        active: req.body.active !== false,
        sortOrder: optionalInt(req.body.sortOrder) ?? 0,
      },
    });
    res.status(201).json(service);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Could not create the service." });
  }
});

app.patch("/api/admin/services/:id", auth, admin, async (req, res) => {
  try {
    const existing = await db.service.findUnique({ where: { id: req.params.id } });
    if (!existing) return res.status(404).json({ error: "Service not found." });
    const data = {};
    if (req.body.name !== undefined) {
      const name = String(req.body.name).trim();
      if (!name) return res.status(400).json({ error: "Service name is required." });
      data.name = name;
    }
    if (req.body.description !== undefined) data.description = String(req.body.description || "").trim() || null;
    if (req.body.pricingType !== undefined || req.body.price !== undefined) {
      const pricing = normalizePricing({
        pricingType: req.body.pricingType !== undefined ? req.body.pricingType : existing.pricingType,
        price: req.body.price !== undefined ? req.body.price : existing.price,
        priceUnit: req.body.priceUnit !== undefined ? req.body.priceUnit : existing.priceUnit,
      });
      if (!pricing) return res.status(400).json({ error: "Enter a price or choose custom quotation." });
      data.price = pricing.price;
      data.pricingType = pricing.pricingType;
      data.priceUnit = pricing.priceUnit;
    } else if (req.body.priceUnit !== undefined) {
      data.priceUnit = String(req.body.priceUnit || "").trim() || null;
    }
    if (req.body.deliveryDays !== undefined) data.deliveryDays = optionalInt(req.body.deliveryDays);
    if (req.body.imageUrl !== undefined) data.imageUrl = String(req.body.imageUrl || "").trim() || null;
    if (req.body.active !== undefined) data.active = !!req.body.active;
    if (req.body.sortOrder !== undefined) data.sortOrder = optionalInt(req.body.sortOrder) ?? 0;
    const service = await db.service.update({ where: { id: req.params.id }, data });
    res.json(service);
  } catch (err) {
    console.error(err);
    if (err.code === "P2025") return res.status(404).json({ error: "Service not found." });
    res.status(500).json({ error: "Could not update the service." });
  }
});

app.delete("/api/admin/services/:id", auth, admin, async (req, res) => {
  try {
    await db.service.delete({ where: { id: req.params.id } });
    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    if (err.code === "P2025") return res.status(404).json({ error: "Service not found." });
    res.status(500).json({ error: "Could not delete the service." });
  }
});

/* ------------------------------ Admin ops -------------------------------- */

const REQUEST_STATUSES = [
  "SUBMITTED",
  "UNDER_REVIEW",
  "QUOTATION_SENT",
  "APPROVED",
  "IN_PROGRESS",
  "WAITING_FOR_CLIENT",
  "COMPLETED",
  "CANCELLED",
];
const csvCell = (value) => `"${String(value == null ? "" : value).replace(/"/g, '""')}"`;

app.get("/api/admin/analytics", auth, admin, async (req, res) => {
  try {
    const now = new Date();
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
    const [totalUsers, newUsersMonth, totalRequests, requestsMonth, paid, pending, failed, groupedServices, collectedAll, collectedMonth] =
      await Promise.all([
        db.user.count(),
        db.user.count({ where: { createdAt: { gte: startOfMonth } } }),
        db.serviceRequest.count(),
        db.serviceRequest.count({ where: { createdAt: { gte: startOfMonth } } }),
        db.payment.count({ where: { status: "PAID" } }),
        db.payment.count({ where: { status: "PENDING" } }),
        db.payment.count({ where: { status: { in: ["FAILED", "CANCELLED"] } } }),
        db.serviceRequest.groupBy({ by: ["serviceName"], _count: { _all: true } }),
        db.payment.aggregate({ where: { status: "PAID" }, _sum: { amount: true } }),
        db.payment.aggregate({ where: { status: "PAID", paidAt: { gte: startOfMonth } }, _sum: { amount: true } }),
      ]);
    const topServices = [...groupedServices]
      .sort((a, b) => b._count._all - a._count._all)
      .slice(0, 6);
    const requestRows = await db.serviceRequest.findMany({
      where: { status: { not: "CANCELLED" } },
      select: { createdAt: true, agreedPrice: true, cataloguePrice: true },
    });
    const orderValue = (row) => row.agreedPrice ?? row.cataloguePrice ?? 0;
    const revenueTotal = requestRows.reduce((sum, row) => sum + orderValue(row), 0);
    const revenueMonth = requestRows
      .filter((row) => row.createdAt >= startOfMonth)
      .reduce((sum, row) => sum + orderValue(row), 0);
    const series = [];
    for (let i = 5; i >= 0; i -= 1) {
      const start = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const end = new Date(now.getFullYear(), now.getMonth() - i + 1, 1);
      const rows = requestRows.filter((row) => row.createdAt >= start && row.createdAt < end);
      series.push({
        month: start.toISOString().slice(0, 7),
        revenue: rows.reduce((sum, row) => sum + orderValue(row), 0),
        requests: rows.length,
      });
    }
    const collected = collectedAll._sum.amount || 0;
    res.json({
      totalUsers,
      newUsersMonth,
      totalRequests,
      requestsMonth,
      payments: { paid, pending, failed },
      revenue: {
        total: revenueTotal,
        thisMonth: revenueMonth,
        collected,
        collectedThisMonth: collectedMonth._sum.amount || 0,
        outstanding: Math.max(0, revenueTotal - collected),
      },
      topServices,
      series,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Could not load analytics." });
  }
});

app.get("/api/admin/payments", auth, admin, async (req, res) => {
  try {
    const where = {};
    if (req.query.status) where.status = String(req.query.status).toUpperCase();
    if (req.query.from) {
      const from = new Date(String(req.query.from));
      if (!Number.isNaN(from.getTime())) where.createdAt = { gte: from };
    }
    const payments = await db.payment.findMany({
      where,
      include: { request: { include: { user: { select: { id: true, email: true, name: true } } } } },
      orderBy: { createdAt: "desc" },
      take: 300,
    });
    res.json(payments);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Could not load payments." });
  }
});

app.get("/api/admin/users", auth, admin, async (req, res) => {
  try {
    const users = await db.user.findMany({
      orderBy: { createdAt: "desc" },
      take: 500,
      include: {
        _count: { select: { requests: true } },
        payments: { where: { status: "PAID" }, select: { amount: true } },
        requests: { take: 1, orderBy: { createdAt: "desc" }, select: { whatsapp: true } },
      },
    });
    res.json(
      users.map((user) => ({
        id: user.id,
        email: user.email,
        name: user.name,
        active: user.active,
        notes: user.notes,
        createdAt: user.createdAt,
        requests: user._count.requests,
        spent: user.payments.reduce((sum, payment) => sum + payment.amount, 0),
        whatsapp: user.requests[0]?.whatsapp || null,
      }))
    );
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Could not load users." });
  }
});

app.get("/api/admin/users/:id", auth, admin, async (req, res) => {
  try {
    const user = await db.user.findUnique({
      where: { id: req.params.id },
      include: {
        requests: {
          orderBy: { createdAt: "desc" },
          include: { payments: { orderBy: { createdAt: "desc" } } },
        },
      },
    });
    if (!user) return res.status(404).json({ error: "User not found." });
    res.json({
      id: user.id,
      email: user.email,
      name: user.name,
      active: user.active,
      notes: user.notes,
      createdAt: user.createdAt,
      requests: user.requests.map((request) => {
        const paidPayment = request.payments.find((payment) => payment.status === "PAID");
        const latestPayment = request.payments[0];
        return {
          id: request.id,
          reference: request.reference,
          serviceName: request.serviceName,
          status: request.status,
          agreedPrice: request.agreedPrice,
          cataloguePrice: request.cataloguePrice,
          whatsapp: request.whatsapp,
          invoiceNumber: request.invoiceNumber,
          invoiceToken: request.invoiceToken,
          createdAt: request.createdAt,
          paymentStatus: paidPayment
            ? "PAID"
            : latestPayment
            ? latestPayment.status
            : request.agreedPrice
            ? "UNPAID"
            : "NOT SET",
          payments: request.payments.map((payment) => ({
            id: payment.id,
            amount: payment.amount,
            status: payment.status,
            method: payment.method,
            reference: payment.reference,
            createdAt: payment.createdAt,
            paidAt: payment.paidAt,
          })),
        };
      }),
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Could not load the user." });
  }
});

app.patch("/api/admin/users/:id", auth, admin, async (req, res) => {
  try {
    const data = {};
    let passwordChanged = false;
    if (req.body.email !== undefined) {
      const email = norm(req.body.email);
      if (!isEmail(email)) return res.status(400).json({ error: "Enter a valid email." });
      const existing = await db.user.findUnique({ where: { email } });
      if (existing && existing.id !== req.params.id) {
        return res.status(409).json({ error: "That email is already used by another account." });
      }
      data.email = email;
      data.emailVerifiedAt = new Date();
    }
    if (req.body.name !== undefined) data.name = String(req.body.name || "").trim() || null;
    if (req.body.notes !== undefined) data.notes = String(req.body.notes || "").trim() || null;
    if (req.body.active !== undefined) data.active = !!req.body.active;
    if (req.body.password !== undefined && String(req.body.password).length > 0) {
      if (String(req.body.password).length < 8) {
        return res.status(400).json({ error: "Password must be at least 8 characters." });
      }
      data.passwordHash = await bcrypt.hash(String(req.body.password), 10);
      data.passwordSetAt = new Date();
      passwordChanged = true;
    }
    if (!Object.keys(data).length) return res.status(400).json({ error: "Nothing to update." });
    const user = await db.user.update({ where: { id: req.params.id }, data });
    if (passwordChanged) await db.trustedDevice.deleteMany({ where: { userId: user.id } });
    res.json({
      id: user.id,
      email: user.email,
      name: user.name,
      active: user.active,
      notes: user.notes,
      createdAt: user.createdAt,
    });
  } catch (err) {
    console.error(err);
    if (err.code === "P2025") return res.status(404).json({ error: "User not found." });
    res.status(500).json({ error: "Could not update the user." });
  }
});

app.post("/api/admin/email", auth, admin, async (req, res) => {
  try {
    const email = norm(req.body.email);
    const subject = String(req.body.subject || "").trim();
    const message = String(req.body.message || "").trim();
    if (!isEmail(email)) return res.status(400).json({ error: "Enter a valid email." });
    if (!subject || !message) return res.status(400).json({ error: "Enter a subject and message." });
    const settings = await getSettings();
    const html = emailLayout(
      subject,
      `<div style="white-space:pre-wrap;font-size:14px;line-height:1.7;">${escapeHtml(message).replace(
        /\n/g,
        "<br/>"
      )}</div>`,
      settings
    );
    await sendEmail(email, subject, message, html);
    const user = await db.user.findUnique({ where: { email } });
    if (user) {
      await notifyUser(user.id, "MESSAGE", subject, "You have a new message from NebeluRw. Check your email.", null);
    }
    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(503).json({ error: "The email could not be sent." });
  }
});

app.post("/api/admin/requests", auth, admin, async (req, res) => {
  try {
    const email = norm(req.body.email);
    const name = String(req.body.name || "").trim() || null;
    const whatsapp = String(req.body.whatsapp || "").replace(/[^\d+]/g, "");
    const description = String(req.body.description || "").trim();
    const status = String(req.body.status || "SUBMITTED").toUpperCase();
    if (!isEmail(email)) return res.status(400).json({ error: "Enter a valid client email." });
    if (!/^\+?\d{9,15}$/.test(whatsapp)) return res.status(400).json({ error: "Enter a valid WhatsApp number." });
    if (description.length < 10) return res.status(400).json({ error: "Describe the request in at least 10 characters." });
    if (!REQUEST_STATUSES.includes(status)) return res.status(400).json({ error: "Invalid status." });
    const service = await db.service.findUnique({
      where: { id: String(req.body.serviceId || "") },
      include: { category: true },
    });
    if (!service) return res.status(400).json({ error: "Choose a valid service." });
    const agreed = optionalInt(req.body.agreedPrice);
    let user = await db.user.findUnique({ where: { email } });
    if (!user) {
      user = await db.user.create({ data: { email, name, emailVerifiedAt: new Date() } });
    } else if (name && !user.name) {
      user = await db.user.update({ where: { id: user.id }, data: { name } });
    }
    const created = await db.serviceRequest.create({
      data: {
        reference: ref(),
        userId: user.id,
        serviceId: service.id,
        serviceGroup: service.category.name,
        serviceName: service.name,
        cataloguePrice: service.price ?? 0,
        agreedPrice: agreed && agreed > 0 ? agreed : null,
        status,
        description,
        whatsapp,
        source: "ADMIN",
        invoiceNumber: await newInvoiceNumber(),
        invoiceToken: crypto.randomBytes(24).toString("hex"),
        invoiceIssuedAt: new Date(),
        activities: {
          create: {
            title: "Request created by NebeluRw",
            message: "This request was created on your behalf by our team.",
          },
        },
      },
    });
    await notifyUser(
      user.id,
      "REQUEST_CREATED",
      "New service request",
      `${created.reference}: ${service.name} was created for you.`,
      created.id
    );
    sendInvoiceEmail(created, user, { paid: false, origin: appOrigin(req) }).catch((err) =>
      console.error("admin invoice email failed", err.message)
    );
    res.status(201).json(created);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Could not create the request." });
  }
});

app.post("/api/admin/requests/:id/invoice/send", auth, admin, async (req, res) => {
  try {
    const request = await db.serviceRequest.findUnique({
      where: { id: req.params.id },
      include: { user: true, payments: { orderBy: { createdAt: "desc" } } },
    });
    if (!request) return res.status(404).json({ error: "Request not found." });
    if (!request.invoiceToken) {
      request.invoiceNumber = await newInvoiceNumber();
      request.invoiceToken = crypto.randomBytes(24).toString("hex");
      request.invoiceIssuedAt = new Date();
      await db.serviceRequest.update({
        where: { id: request.id },
        data: {
          invoiceNumber: request.invoiceNumber,
          invoiceToken: request.invoiceToken,
          invoiceIssuedAt: request.invoiceIssuedAt,
        },
      });
    }
    await sendInvoiceEmail(request, request.user, { paid: isInvoicePaid(request), origin: appOrigin(req) });
    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(503).json({ error: "The invoice email could not be sent." });
  }
});

async function invoiceRows() {
  return db.serviceRequest.findMany({
    where: { invoiceNumber: { not: null } },
    include: {
      user: { select: { email: true, name: true } },
      payments: { where: { status: "PAID" }, select: { id: true } },
    },
    orderBy: { invoiceIssuedAt: "desc" },
    take: 1000,
  });
}

app.post("/api/admin/requests/:id/payment/manual", auth, admin, async (req, res) => {
  try {
    const request = await db.serviceRequest.findUnique({ where: { id: req.params.id }, include: { user: true } });
    if (!request) return res.status(404).json({ error: "Request not found." });
    const alreadyPaid = await db.payment.findFirst({ where: { requestId: request.id, status: "PAID" } });
    if (alreadyPaid) return res.status(409).json({ error: "This order is already marked paid." });
    const amount = request.agreedPrice ?? request.cataloguePrice;
    if (!(amount > 0)) return res.status(400).json({ error: "Set an agreed price before confirming payment." });
    const reference = `MANUAL-${Date.now().toString(36).toUpperCase()}-${crypto
      .randomBytes(2)
      .toString("hex")
      .toUpperCase()}`;
    const payment = await db.payment.create({
      data: {
        requestId: request.id,
        userId: request.userId,
        reference,
        amount,
        currency: "RWF",
        status: "PAID",
        method: String(req.body.method || "MANUAL").toUpperCase(),
        paidAt: new Date(),
      },
    });
    const invoiceData = { invoicePaidAt: new Date() };
    if (!request.invoiceToken) {
      invoiceData.invoiceNumber = await newInvoiceNumber();
      invoiceData.invoiceToken = crypto.randomBytes(24).toString("hex");
      invoiceData.invoiceIssuedAt = new Date();
    }
    const paidRequest = await db.serviceRequest.update({
      where: { id: request.id },
      data: invoiceData,
      include: { user: true },
    });
    await db.activity.create({
      data: {
        requestId: request.id,
        title: "Payment confirmed",
        message: `Payment of ${money(amount)} was confirmed by NebeluRw.`,
      },
    });
    await notifyUser(
      request.userId,
      "PAYMENT",
      "Payment confirmed",
      `We confirmed your payment of ${money(amount)} for ${request.reference}.`,
      request.id
    );
    sendInvoiceEmail(paidRequest, paidRequest.user, { paid: true, origin: appOrigin(req) }).catch((err) =>
      console.error("manual paid invoice email failed", err.message)
    );
    res.status(201).json(payment);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Could not confirm the payment." });
  }
});

app.get("/api/admin/invoices", auth, admin, async (req, res) => {
  try {
    const requests = await invoiceRows();
    res.json(
      requests.map((request) => ({
        id: request.id,
        invoiceNumber: request.invoiceNumber,
        invoiceToken: request.invoiceToken,
        reference: request.reference,
        serviceName: request.serviceName,
        clientEmail: request.user.email,
        clientName: request.user.name,
        amount: request.agreedPrice ?? request.cataloguePrice,
        paid: !!request.invoicePaidAt || request.payments.length > 0,
        issuedAt: request.invoiceIssuedAt || request.createdAt,
        source: request.source,
        whatsapp: request.whatsapp,
      }))
    );
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Could not load invoices." });
  }
});

app.get("/api/admin/invoices.csv", auth, admin, async (req, res) => {
  try {
    const requests = await invoiceRows();
    const header = ["Invoice", "Order", "Client", "Email", "Service", "Amount (RWF)", "Status", "Issued"];
    const rows = requests.map((request) => [
      request.invoiceNumber,
      request.reference,
      request.user.name || "",
      request.user.email,
      request.serviceName,
      request.agreedPrice ?? request.cataloguePrice,
      request.invoicePaidAt || request.payments.length ? "PAID" : "UNPAID",
      (request.invoiceIssuedAt || request.createdAt).toISOString().slice(0, 10),
    ]);
    const csv = [header, ...rows].map((row) => row.map(csvCell).join(",")).join("\n");
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", 'attachment; filename="nebelurw-invoices.csv"');
    res.send(csv);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Could not export invoices." });
  }
});

app.get("/api/admin/settings", auth, admin, async (req, res) => res.json(await getSettings()));

app.put("/api/admin/settings", auth, admin, async (req, res) => {
  try {
    const allowed = ["companyName", "email", "phone", "whatsapp", "website", "invoiceFooter"];
    const updates = allowed
      .filter((key) => req.body[key] !== undefined)
      .map((key) =>
        db.setting.upsert({
          where: { key },
          update: { value: String(req.body[key]) },
          create: { key, value: String(req.body[key]) },
        })
      );
    if (updates.length) await db.$transaction(updates);
    res.json(await getSettings());
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Could not save settings." });
  }
});

app.post("/api/admin/monthly-report", auth, admin, async (req, res) => {
  try {
    const report = await buildMonthlyReport();
    const settings = await getSettings();
    await sendEmail(ADMIN_EMAIL, `NebeluRw monthly report — ${report.label}`, report.text, monthlyReportHtml(report, settings));
    res.json({ ok: true, report });
  } catch (err) {
    console.error(err);
    res.status(503).json({ error: "The monthly report could not be sent." });
  }
});

app.get("/api/cron/monthly-report", async (req, res) => {
  const secret = process.env.CRON_SECRET;
  if (!secret) return res.status(503).json({ error: "CRON_SECRET is not configured." });
  if (req.headers.authorization !== `Bearer ${secret}`) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  try {
    const report = await buildMonthlyReport();
    const settings = await getSettings();
    await sendEmail(ADMIN_EMAIL, `NebeluRw monthly report — ${report.label}`, report.text, monthlyReportHtml(report, settings));
    res.json({ ok: true, report });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Could not send the monthly report." });
  }
});

app.get("/api/admin/summary", auth, admin, async (req, res) => {
  try {
    const [total, pending, inProgress, completed] = await Promise.all([
      db.serviceRequest.count(),
      db.serviceRequest.count({ where: { status: { in: ["SUBMITTED", "UNDER_REVIEW"] } } }),
      db.serviceRequest.count({ where: { status: "IN_PROGRESS" } }),
      db.serviceRequest.count({ where: { status: "COMPLETED" } }),
    ]);
    res.json({ total, pending, inProgress, completed });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Could not load summary." });
  }
});

module.exports = app;
if (require.main === module) app.listen(PORT, () => console.log("NebeluRw API on " + PORT));
