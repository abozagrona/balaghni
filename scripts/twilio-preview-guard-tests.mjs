import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { registerHooks } from "node:module";
import { pathToFileURL } from "node:url";
import twilio from "twilio";

process.env.SESSION_HMAC_SECRET = crypto.randomBytes(32).toString("hex");
process.env.NEXT_PUBLIC_SUPABASE_URL = "https://balaghni-unit-test.supabase.co";
process.env.TWILIO_CONTENT_SID_OTP = "HX_MOCK_PROD_OTP";

const projectRoot = process.cwd();

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "next/server") {
      return nextResolve("next/server.js", context);
    }
    if (specifier.startsWith("@/")) {
      const base = path.join(projectRoot, "src", specifier.slice(2));
      for (const candidate of [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts")]) {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return nextResolve(pathToFileURL(candidate).href, context);
        }
      }
    }
    return nextResolve(specifier, context);
  },
});

const guardMod = await import("@/lib/twilio-preview-guard");
const otpService = await import("@/lib/otp-service");
const templateMgr = await import("@/lib/twilio-template-manager");

const results = [];
async function runTest(name, fn) {
  try {
    await fn();
    results.push({ name, status: "PASS" });
    console.log(`✅ PASS: ${name}`);
  } catch (err) {
    results.push({ name, status: "FAIL", err });
    console.error(`❌ FAIL: ${name}`, err);
  }
}

await runTest("1. VERCEL_ENV=preview يرفض جميع مسارات إرسال Twilio دون أي اتصال شبكي", async () => {
  const origFetch = globalThis.fetch;
  const prevEnv = {
    VERCEL_ENV: process.env.VERCEL_ENV,
    TWILIO_ACCOUNT_SID: process.env.TWILIO_ACCOUNT_SID,
    TWILIO_AUTH_TOKEN: process.env.TWILIO_AUTH_TOKEN,
    TWILIO_WHATSAPP_FROM: process.env.TWILIO_WHATSAPP_FROM,
    TWILIO_CONTENT_SID_OTP: process.env.TWILIO_CONTENT_SID_OTP,
    TWILIO_WEBHOOK_BASE_URL: process.env.TWILIO_WEBHOOK_BASE_URL,
    WHATSAPP_ACTIVE_PROVIDER: process.env.WHATSAPP_ACTIVE_PROVIDER,
  };

  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls += 1;
    throw new Error("Network call must NOT happen in preview");
  };

  try {
    process.env.VERCEL_ENV = "preview";
    process.env.TWILIO_ACCOUNT_SID = "AC_MOCK_PREVIEW_000000000000000000";
    process.env.TWILIO_AUTH_TOKEN = "mock_preview_auth_token";
    process.env.TWILIO_WHATSAPP_FROM = "whatsapp:+14155238886";
    process.env.TWILIO_CONTENT_SID_OTP = "HX_MOCK_PREVIEW_OTP";
    process.env.TWILIO_WEBHOOK_BASE_URL = "https://balaghni-preview-zagrona.vercel.app";
    process.env.WHATSAPP_ACTIVE_PROVIDER = "twilio";

    assert.deepEqual(guardMod.checkTwilioOutboundAllowed(), {
      allowed: false,
      error: guardMod.TWILIO_PREVIEW_BLOCKED_ERROR,
    });

    const otpRes = await otpService.sendOtpViaWhatsapp("218911234567", "123456");
    assert.equal(otpRes.ok, false);
    assert.equal(otpRes.error, guardMod.TWILIO_PREVIEW_BLOCKED_ERROR);

    const alertRes = await otpService.sendWhatsappAlertMessage(
      "218911234567",
      "تنبيه تجريبي",
      null,
      {
        twilioContentSid: "HX_MOCK_PREVIEW_ALERT",
        twilioContentVariables: { "1": "LY-TEST-0001" },
      }
    );
    assert.equal(alertRes.ok, false);
    assert.equal(alertRes.error, guardMod.TWILIO_PREVIEW_BLOCKED_ERROR);

    const tplRes = await templateMgr.sendTwilioContentMessage({
      to: "218911234567",
      contentSid: "HX_MOCK_PREVIEW_TPL",
      contentVariables: { "1": "test" },
    });
    assert.equal(tplRes.ok, false);
    assert.equal(tplRes.error, guardMod.TWILIO_PREVIEW_BLOCKED_ERROR);

    assert.equal(fetchCalls, 0, "يجب عدم حدوث أي اتصال شبكي بـ Twilio في بيئة Preview");
  } finally {
    globalThis.fetch = origFetch;
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

await runTest("2. VERCEL_ENV=production يحافظ على السلوك الأصلي للإرسال (Mock فقط دون إرسال حقيقي)", async () => {
  const origFetch = globalThis.fetch;
  const prevEnv = {
    VERCEL_ENV: process.env.VERCEL_ENV,
    TWILIO_ACCOUNT_SID: process.env.TWILIO_ACCOUNT_SID,
    TWILIO_AUTH_TOKEN: process.env.TWILIO_AUTH_TOKEN,
    TWILIO_WHATSAPP_FROM: process.env.TWILIO_WHATSAPP_FROM,
    TWILIO_CONTENT_SID_OTP: process.env.TWILIO_CONTENT_SID_OTP,
    TWILIO_WEBHOOK_BASE_URL: process.env.TWILIO_WEBHOOK_BASE_URL,
    WHATSAPP_ACTIVE_PROVIDER: process.env.WHATSAPP_ACTIVE_PROVIDER,
  };

  const calls = [];
  globalThis.fetch = async (url) => {
    const u = String(url);
    calls.push(u);
    if (u.includes("/ApprovalRequests")) {
      return new Response(JSON.stringify({ whatsapp: { status: "approved" } }), { status: 200 });
    }
    if (u.includes("/Messages.json")) {
      return new Response(
        JSON.stringify({ sid: "SM_MOCK_PROD_OK", status: "queued" }),
        { status: 201 }
      );
    }
    return new Response(JSON.stringify({}), { status: 200 });
  };

  try {
    process.env.VERCEL_ENV = "production";
    process.env.TWILIO_ACCOUNT_SID = "AC_MOCK_PROD_00000000000000000000";
    process.env.TWILIO_AUTH_TOKEN = "mock_prod_auth_token";
    process.env.TWILIO_WHATSAPP_FROM = "whatsapp:+14155238886";
    process.env.TWILIO_CONTENT_SID_OTP = "HX_MOCK_PROD_OTP";
    process.env.TWILIO_WEBHOOK_BASE_URL = "https://www.balaghni.ly";
    process.env.WHATSAPP_ACTIVE_PROVIDER = "twilio";

    assert.deepEqual(guardMod.checkTwilioOutboundAllowed(), { allowed: true });

    const otpRes = await otpService.sendOtpViaWhatsapp("218911234567", "654321");
    assert.equal(otpRes.ok, true, `sendOtpViaWhatsapp failed: ${otpRes.error}`);
    assert.equal(otpRes.idMessage, "SM_MOCK_PROD_OK");

    const alertRes = await otpService.sendWhatsappAlertMessage(
      "218911234567",
      "تنبيه",
      null,
      {
        twilioContentSid: "HX_MOCK_PROD_ALERT",
        twilioContentVariables: { "1": "LY-TEST-0001" },
      }
    );
    assert.equal(alertRes.ok, true, `sendWhatsappAlertMessage failed: ${alertRes.error}`);
    assert.equal(alertRes.idMessage, "SM_MOCK_PROD_OK");

    assert.equal(calls.some((u) => u.includes("/Messages.json")), true);
  } finally {
    globalThis.fetch = origFetch;
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

await runTest("3. VERCEL_ENV=production يحافظ على السلوك الأصلي للدالتين sendWhatsappAlertMessage وsendTwilioContentMessage (Mock فقط)", async () => {
  const origFetch = globalThis.fetch;
  const origTwilioRequest = twilio.RequestClient.prototype.request;
  const prevEnv = {
    VERCEL_ENV: process.env.VERCEL_ENV,
    TWILIO_ACCOUNT_SID: process.env.TWILIO_ACCOUNT_SID,
    TWILIO_AUTH_TOKEN: process.env.TWILIO_AUTH_TOKEN,
    TWILIO_WHATSAPP_FROM: process.env.TWILIO_WHATSAPP_FROM,
    TWILIO_MESSAGING_SERVICE_SID: process.env.TWILIO_MESSAGING_SERVICE_SID,
    TWILIO_WEBHOOK_BASE_URL: process.env.TWILIO_WEBHOOK_BASE_URL,
    WHATSAPP_ACTIVE_PROVIDER: process.env.WHATSAPP_ACTIVE_PROVIDER,
  };

  const fetchBodies = [];
  const sdkRequests = [];

  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (u.includes("/ApprovalRequests")) {
      return new Response(JSON.stringify({ whatsapp: { status: "approved" } }), { status: 200 });
    }
    if (u.includes("/Messages.json")) {
      fetchBodies.push(String(init?.body || ""));
      return new Response(
        JSON.stringify({ sid: "SM_MOCK_ALERT_PROD", status: "queued" }),
        { status: 201 }
      );
    }
    return new Response(JSON.stringify({}), { status: 200 });
  };

  twilio.RequestClient.prototype.request = async (opts) => {
    sdkRequests.push({ uri: opts.uri, data: opts.data });
    return {
      statusCode: 201,
      body: { sid: "SM_MOCK_SDK_PROD", status: "queued" },
      headers: {},
    };
  };

  try {
    process.env.VERCEL_ENV = "production";
    process.env.TWILIO_ACCOUNT_SID = "AC00000000000000000000000000000000";
    process.env.TWILIO_AUTH_TOKEN = "mock_prod_auth_token";
    process.env.TWILIO_WHATSAPP_FROM = "whatsapp:+14155238886";
    delete process.env.TWILIO_MESSAGING_SERVICE_SID;
    process.env.TWILIO_WEBHOOK_BASE_URL = "https://www.balaghni.ly";
    process.env.WHATSAPP_ACTIVE_PROVIDER = "twilio";

    const alertRes = await otpService.sendWhatsappAlertMessage(
      "218911234567",
      "تنبيه مركبة",
      null,
      {
        twilioContentSid: "HX_MOCK_ALERT_PROD",
        twilioContentVariables: { "1": "LY-PROD-0001" },
      }
    );
    assert.equal(alertRes.ok, true, `sendWhatsappAlertMessage failed: ${alertRes.error}`);
    assert.equal(alertRes.idMessage, "SM_MOCK_ALERT_PROD");
    assert.equal(fetchBodies.length, 1);
    assert.equal(fetchBodies[0].includes("HX_MOCK_ALERT_PROD"), true);

    const tplRes = await templateMgr.sendTwilioContentMessage({
      to: "218911234567",
      contentSid: "HX_MOCK_TPL_PROD",
      contentVariables: { "1": "LY-PROD-0002" },
    });
    assert.equal(tplRes.ok, true, `sendTwilioContentMessage failed: ${tplRes.error}`);
    assert.equal(tplRes.sid, "SM_MOCK_SDK_PROD");
    assert.equal(sdkRequests.length, 1);
    assert.equal(sdkRequests[0].data.ContentSid, "HX_MOCK_TPL_PROD");
    assert.equal(sdkRequests[0].data.To, "whatsapp:+218911234567");
  } finally {
    globalThis.fetch = origFetch;
    twilio.RequestClient.prototype.request = origTwilioRequest;
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

const failed = results.filter((r) => r.status === "FAIL");
console.log(`\n=== TWILIO PREVIEW GUARD TESTS: ${results.length - failed.length}/${results.length} PASSED ===`);
if (failed.length > 0) {
  process.exit(1);
}
