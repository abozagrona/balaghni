import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { registerHooks } from "node:module";
import { pathToFileURL } from "node:url";

process.env.SESSION_HMAC_SECRET = crypto.randomBytes(32).toString("hex");
process.env.NEXT_PUBLIC_SUPABASE_URL = "https://balaghni-unit-test.supabase.co";
delete process.env.SESSION_HMAC_SECRET_PREVIOUS;
delete process.env.SESSION_HMAC_KEY_VERSION;
delete process.env.SESSION_PHONE_HMAC_KEY_VERSION;
delete process.env.SESSION_OTP_HMAC_KEY_VERSION;
delete process.env.SESSION_ENC_KEY_VERSION;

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

const otpCrypto = await import("@/lib/otp-crypto");
const df = await import("@/lib/delivery-fallback");
const workerMod = await import("@/lib/whatsapp-fallback-worker");
const workerRoute = await import("@/app/api/worker/whatsapp-fallback/route");
const schedulerMod = await import("./whatsapp-fallback-scheduler.mjs");

function createWorkerMockStore() {
  const deliveries = new Map();
  const otpSessions = new Map();
  const rpcCalls = [];

  function seedOtpSession(t0, phone, otp, messageSid, opts = {}) {
    const salt = otpCrypto.generateOtpSessionSalt();
    const ph = otpCrypto.computePhoneHmac(phone);
    const oh = otpCrypto.computeOtpHmac(otp, salt);
    const enc = otpCrypto.encryptOtpPayload({
      phone,
      otp,
      phoneHash: ph.phoneHash,
      sessionSalt: salt,
    });
    const sessionId = crypto.randomUUID();
    otpSessions.set(sessionId, {
      id: sessionId,
      status: opts.sessionStatus ?? "active",
      expires_at: new Date(opts.sessionExpiresAtMs ?? t0 + 300_000).toISOString(),
      otp_payload_enc: enc.ciphertext,
      phone_hash: ph.phoneHash,
      session_salt: salt,
      otp_hash: oh.otpHash,
      enc_key_version: 1,
    });
    deliveries.set(messageSid, {
      message_sid: messageSid,
      message_kind: "otp",
      report_id: null,
      tag_code: null,
      otp_session_id: sessionId,
      phone_hmac_key_version: 1,
      status: opts.whatsappStatus ?? "sent",
      sms_fallback_state: opts.smsFallbackState ?? "queued",
      fallback_after_at: t0 + 60_000,
      claim_token: opts.claimToken ?? null,
      claim_expires_at: opts.claimExpiresAtMs ?? null,
      sms_provider_id: null,
      error: null,
    });
    return { sessionId, messageSid };
  }

  const executor = async (fnName, args) => {
    rpcCalls.push({ fnName, args });

    if (fnName === "reconcile_stale_whatsapp_claims") {
      const nowMs = new Date(args.p_now).getTime();
      let abandonedCount = 0;
      let purgedTrackingCount = 0;
      let purgedOtpCount = 0;

      for (const d of deliveries.values()) {
        if (
          (d.sms_fallback_state === "claimed" || d.sms_fallback_state === "sending") &&
          d.claim_expires_at &&
          d.claim_expires_at <= nowMs
        ) {
          d.sms_fallback_state = "abandoned_unknown";
          d.claim_token = null;
          d.claim_expires_at = null;
          d.error = "claim_lease_expired";
          abandonedCount += 1;
        }
      }

      if (args.p_cleanup_expired) {
        for (const [sid, d] of deliveries.entries()) {
          if (
            (d.sms_fallback_state === "sent" || d.sms_fallback_state === "skipped") &&
            d.fallback_after_at + 7 * 24 * 60 * 60 * 1000 <= nowMs
          ) {
            deliveries.delete(sid);
            purgedTrackingCount += 1;
          }
        }
        for (const [id, s] of otpSessions.entries()) {
          if (new Date(s.expires_at).getTime() + 24 * 60 * 60 * 1000 <= nowMs) {
            otpSessions.delete(id);
            purgedOtpCount += 1;
          }
        }
      }

      return {
        data: {
          abandoned_count: abandonedCount,
          purged_tracking_count: purgedTrackingCount,
          purged_otp_count: purgedOtpCount,
        },
        error: null,
      };
    }

    if (fnName === "claim_due_whatsapp_fallbacks") {
      const nowMs = new Date(args.p_now).getTime();
      const limit = Number(args.p_limit || 20);
      const leaseSeconds = Number(args.p_lease_seconds || 120);
      const items = [];
      for (const d of deliveries.values()) {
        if (items.length >= limit) break;
        const confirmed = d.status === "delivered" || d.status === "read";
        if (
          d.sms_fallback_state === "queued" &&
          !confirmed &&
          d.fallback_after_at <= nowMs
        ) {
          d.sms_fallback_state = "claimed";
          d.claim_token = crypto.randomUUID();
          d.claim_expires_at = nowMs + leaseSeconds * 1000;
          items.push({
            message_sid: d.message_sid,
            message_kind: d.message_kind,
            report_id: d.report_id,
            tag_code: d.tag_code,
            otp_session_id: d.otp_session_id,
            phone_hmac_key_version: d.phone_hmac_key_version,
            claim_token: d.claim_token,
            claim_expires_at: new Date(d.claim_expires_at).toISOString(),
          });
        }
      }
      return { data: items, error: null };
    }

    if (fnName === "transition_sms_claim_to_sending") {
      const d = deliveries.get(args.p_message_sid);
      const nowMs = new Date(args.p_now).getTime();
      if (!d) return { data: { can_send: false, reason: "not_found" }, error: null };
      if (d.status === "delivered" || d.status === "read") {
        d.sms_fallback_state = "skipped";
        return { data: { can_send: false, reason: "whatsapp_already_delivered" }, error: null };
      }
      if (
        d.sms_fallback_state !== "claimed" ||
        d.claim_token !== args.p_claim_token ||
        (d.claim_expires_at && d.claim_expires_at <= nowMs)
      ) {
        return { data: { can_send: false, reason: "invalid_or_expired_claim" }, error: null };
      }
      d.sms_fallback_state = "sending";
      return { data: { can_send: true, reason: "sending" }, error: null };
    }

    if (fnName === "get_otp_session_for_worker_fallback") {
      const s = otpSessions.get(args.p_otp_session_id);
      if (!s) return { data: null, error: null };
      return {
        data: {
          session_id: s.id,
          status: s.status,
          expires_at: s.expires_at,
          otp_payload_enc: s.otp_payload_enc,
          phone_hash: s.phone_hash,
          session_salt: s.session_salt,
          enc_key_version: s.enc_key_version,
        },
        error: null,
      };
    }

    if (fnName === "complete_sms_fallback_delivery") {
      const d = deliveries.get(args.p_message_sid);
      if (!d || d.claim_token !== args.p_claim_token) {
        return { data: { completed: false }, error: null };
      }
      const lateCancelled = d.status === "delivered" || d.status === "read";
      d.sms_fallback_state = lateCancelled ? "skipped" : args.p_final_state;
      d.sms_provider_id = args.p_sms_provider_id;
      d.error = args.p_error;
      d.claim_token = null;
      d.claim_expires_at = null;
      return {
        data: {
          completed: true,
          sms_fallback_state: d.sms_fallback_state,
          late_cancelled: lateCancelled,
        },
        error: null,
      };
    }

    if (fnName === "update_whatsapp_delivery_status") {
      const d = deliveries.get(args.p_message_sid);
      if (!d) return { data: { updated: false }, error: null };
      d.status = args.p_status;
      return { data: { updated: true, status: d.status }, error: null };
    }

    return { data: null, error: new Error(`Unexpected RPC: ${fnName}`) };
  };

  return { deliveries, otpSessions, rpcCalls, seedOtpSession, executor };
}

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

// ============================================================================
// أولاً — اختبارات التنظيف (cleanupOnly)
// ============================================================================

await runTest("1.1 cleanupOnly ينفذ التنظيف فقط دون استدعاء claimDueWhatsappFallbacks أو sendOtpSms", async () => {
  const store = createWorkerMockStore();
  df.setDeliveryFallbackRpcExecutorForTest(store.executor);
  const prevCron = process.env.CRON_SECRET;
  try {
    process.env.CRON_SECRET = "cron_secret_cleanup_test_1234567890";
    const t0 = Date.now();
    // رسالة مستحقة جاهزة للإرسال، يجب ألا تُمس في وضع التنظيف
    store.seedOtpSession(t0, "218911234567", "111222", "SM_DUE_DURING_CLEANUP");
    // حجز جارٍ لم ينتهِ بعد (Lease سارٍ)، يجب ألا يُفقد
    store.seedOtpSession(t0, "218911234568", "333444", "SM_ACTIVE_SENDING", {
      smsFallbackState: "sending",
      claimToken: "active-claim-token",
      claimExpiresAtMs: t0 + 120_000,
    });

    let smsCalls = 0;
    const directStats = await workerMod.runWhatsappFallbackWorkerCycle({
      nowMs: t0 + 61_000,
      cleanupOnly: true,
      deps: {
        sendOtpSms: async () => {
          smsCalls += 1;
          return { ok: true, httpStatus: 200, id: "never" };
        },
      },
    });

    assert.equal(directStats.ok, true);
    assert.equal(directStats.cleanupOnly, true);
    assert.equal(directStats.claimed, 0);
    assert.equal(directStats.sent, 0);
    assert.equal(smsCalls, 0);
    assert.equal(
      store.rpcCalls.some((c) => c.fnName === "claim_due_whatsapp_fallbacks"),
      false,
      "يجب عدم استدعاء claimDueWhatsappFallbacks في وضع cleanupOnly"
    );
    assert.equal(store.deliveries.get("SM_DUE_DURING_CLEANUP").sms_fallback_state, "queued");
    assert.equal(store.deliveries.get("SM_ACTIVE_SENDING").sms_fallback_state, "sending");

    // عبر HTTP route مع ?cleanup=true
    const reqCleanup = {
      headers: new Headers({ authorization: `Bearer ${process.env.CRON_SECRET}` }),
      nextUrl: new URL("https://preview.example/api/worker/whatsapp-fallback?cleanup=true"),
    };
    const resCleanup = await workerRoute.POST(reqCleanup);
    assert.equal(resCleanup.status, 200);
    const body = await resCleanup.json();
    assert.equal(body.ok, true);
    assert.equal(body.cleanupOnly, true);
    assert.equal(body.claimed, 0);
    assert.equal(body.sent, 0);
  } finally {
    df.setDeliveryFallbackRpcExecutorForTest(null);
    if (prevCron === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = prevCron;
  }
});

await runTest("1.2 رفض الطلب غير المصرح به بـ 401 حتى عند استخدام cleanup=true", async () => {
  const prevCron = process.env.CRON_SECRET;
  try {
    process.env.CRON_SECRET = "cron_secret_cleanup_auth_1234567890";
    const reqBad = {
      headers: new Headers({ authorization: "Bearer wrong" }),
      nextUrl: new URL("https://preview.example/api/worker/whatsapp-fallback?cleanup=true"),
    };
    const resBad = await workerRoute.POST(reqBad);
    assert.equal(resBad.status, 401);
  } finally {
    if (prevCron === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = prevCron;
  }
});

// ============================================================================
// ثانياً — اختبارات المشغّل الخارجي (Scheduler)
// ============================================================================

await runTest("2.1 رفض غياب CRON_SECRET وHTTP غير الآمن، وقبول HTTPS وlocalhost مع تمرير الترويسات", async () => {
  assert.throws(
    () =>
      schedulerMod.buildWorkerTriggerRequest({
        baseUrl: "https://balaghni-preview-zagrona.vercel.app",
        cronSecret: "",
      }),
    /CRON_SECRET is required/
  );
  assert.throws(
    () =>
      schedulerMod.buildWorkerTriggerRequest({
        baseUrl: "http://insecure.example.com",
        cronSecret: "secret_123",
      }),
    /must use https:\/\//
  );

  const localBuilt = schedulerMod.buildWorkerTriggerRequest({
    baseUrl: "http://127.0.0.1:3000",
    cronSecret: "local_secret",
  });
  assert.equal(localBuilt.url, "http://127.0.0.1:3000/api/worker/whatsapp-fallback");

  const built = schedulerMod.buildWorkerTriggerRequest({
    baseUrl: "https://balaghni-preview-zagrona.vercel.app/",
    cronSecret: "super_secret_cron_value",
    bypassSecret: "preview_bypass_value",
    cleanup: true,
  });
  assert.equal(
    built.url,
    "https://balaghni-preview-zagrona.vercel.app/api/worker/whatsapp-fallback?cleanup=true"
  );
  assert.equal(built.method, "POST");
  assert.equal(built.headers.Authorization, "Bearer super_secret_cron_value");
  assert.equal(built.headers["x-vercel-protection-bypass"], "preview_bypass_value");
});

await runTest("2.2 التعامل مع 4xx و5xx وTimeout وDNS/Network وJSON غير صالح وعدم تسريب الأسرار", async () => {
  const cronSecret = "top_secret_cron_abc123";
  const bypassSecret = "top_secret_bypass_xyz789";

  // HTTP 4xx -> لا إعادة محاولة
  let calls4xx = 0;
  const r4xx = await schedulerMod.runSingleWorkerTrigger({
    baseUrl: "https://balaghni-preview-zagrona.vercel.app",
    cronSecret,
    bypassSecret,
    maxRetries: 2,
    sleepImpl: async () => {},
    fetchImpl: async () => {
      calls4xx += 1;
      return new Response(
        JSON.stringify({ ok: false, error: `Denied Bearer ${cronSecret} ${bypassSecret}` }),
        { status: 401 }
      );
    },
  });
  assert.equal(r4xx.ok, false);
  assert.equal(r4xx.outcome, "http_4xx");
  assert.equal(calls4xx, 1);
  assert.equal(r4xx.error.includes(cronSecret), false);
  assert.equal(r4xx.error.includes(bypassSecret), false);

  // HTTP 5xx -> إعادة محاولة محدودة بـ backoff
  let calls5xx = 0;
  const delays = [];
  const r5xx = await schedulerMod.runSingleWorkerTrigger({
    baseUrl: "https://balaghni-preview-zagrona.vercel.app",
    cronSecret,
    maxRetries: 1,
    retryBaseDelayMs: 500,
    sleepImpl: async (ms) => delays.push(ms),
    fetchImpl: async () => {
      calls5xx += 1;
      if (calls5xx === 1) {
        return new Response(JSON.stringify({ ok: false, error: "upstream error" }), { status: 503 });
      }
      return new Response(JSON.stringify({ ok: true, claimed: 1, sent: 1 }), { status: 200 });
    },
  });
  assert.equal(r5xx.ok, true);
  assert.equal(calls5xx, 2);
  assert.deepEqual(delays, [500]);

  // Timeout (AbortError) -> نتيجة غير محسومة ولا يعيد الإرسال مباشرة
  let callsTimeout = 0;
  const rTimeout = await schedulerMod.runSingleWorkerTrigger({
    baseUrl: "https://balaghni-preview-zagrona.vercel.app",
    cronSecret,
    maxRetries: 2,
    timeoutMs: 20,
    fetchImpl: async (_url, init) => {
      callsTimeout += 1;
      return new Promise((_resolve, reject) => {
        init.signal.addEventListener("abort", () => {
          const e = new Error("The operation was aborted");
          e.name = "AbortError";
          reject(e);
        });
      });
    },
  });
  assert.equal(rTimeout.ok, false);
  assert.equal(rTimeout.outcome, "timeout_ambiguous");
  assert.equal(rTimeout.ambiguous, true);
  assert.equal(callsTimeout, 1);

  // DNS error (ENOTFOUND)
  const rDns = await schedulerMod.runSingleWorkerTrigger({
    baseUrl: "https://balaghni-preview-zagrona.vercel.app",
    cronSecret,
    maxRetries: 0,
    fetchImpl: async () => {
      const err = new Error("getaddrinfo ENOTFOUND");
      err.code = "ENOTFOUND";
      throw err;
    },
  });
  assert.equal(rDns.ok, false);
  assert.equal(rDns.outcome, "dns_error");

  // Network error (ECONNRESET)
  const rNet = await schedulerMod.runSingleWorkerTrigger({
    baseUrl: "https://balaghni-preview-zagrona.vercel.app",
    cronSecret,
    maxRetries: 0,
    fetchImpl: async () => {
      const err = new Error("socket hang up");
      err.code = "ECONNRESET";
      throw err;
    },
  });
  assert.equal(rNet.ok, false);
  assert.equal(rNet.outcome, "network_error_ambiguous");
  assert.equal(rNet.ambiguous, true);

  // Invalid JSON
  const rBadJson = await schedulerMod.runSingleWorkerTrigger({
    baseUrl: "https://balaghni-preview-zagrona.vercel.app",
    cronSecret,
    maxRetries: 0,
    fetchImpl: async () => new Response("<html>502 Bad Gateway</html>", { status: 200 }),
  });
  assert.equal(rBadJson.ok, false);
  assert.equal(rBadJson.outcome, "invalid_json");
});

await runTest("2.3 عدم تداخل الدورات، Graceful Shutdown مع مهلة shutdownGraceMs، واختبار SIGINT وSIGTERM منفردين", async () => {
  // أ) إيقاف أثناء طلب معلق يكتمل ضمن مهلة shutdownGraceMs
  const logs = [];
  let activeRequests = 0;
  let maxConcurrent = 0;
  let releaseFirst = null;
  let tickCount = 0;

  const runnerGraceOk = schedulerMod.createSchedulerRunner({
    baseUrl: "https://balaghni-preview-zagrona.vercel.app",
    cronSecret: "cron_secret_loop_test_123456",
    intervalMs: 60_000,
    timeoutMs: 5_000,
    shutdownGraceMs: 500,
    maxTicks: 5,
    onLog: (entry) => logs.push(entry),
    sleepImpl: async () => {},
    fetchImpl: async () => {
      tickCount += 1;
      activeRequests += 1;
      maxConcurrent = Math.max(maxConcurrent, activeRequests);
      if (tickCount === 1) {
        await new Promise((r) => {
          releaseFirst = r;
        });
      }
      activeRequests -= 1;
      return new Response(JSON.stringify({ ok: true, claimed: 0, sent: 0 }), { status: 200 });
    },
  });

  const loopPromise = runnerGraceOk.startLoop();
  await new Promise((r) => setTimeout(r, 20));
  const overlapping = await runnerGraceOk.runTick();
  assert.equal(overlapping, null, "يجب منع بدء دورة متزامنة أثناء تنفيذ دورة حالية");
  runnerGraceOk.stop();
  releaseFirst();

  const summaryOk = await loopPromise;
  assert.equal(maxConcurrent, 1);
  assert.equal(summaryOk.ticks, 1, "يجب عدم بدء دورة جديدة بعد إشارة الإيقاف");
  assert.equal(summaryOk.stopped, true);
  assert.equal(summaryOk.timedOutOnShutdown, false);
  assert.equal(logs.length, 1);
  assert.equal(JSON.stringify(logs).includes("cron_secret_loop_test_123456"), false);

  // ب) انتهاء مهلة shutdownGraceMs مع طلب معلق لا يتحرر يدوياً -> ambiguous ولا إعادة محاولة
  const graceLogs = [];
  let graceFetchCalls = 0;
  let abortObserved = false;
  const runnerGraceTimeout = schedulerMod.createSchedulerRunner({
    baseUrl: "https://balaghni-preview-zagrona.vercel.app",
    cronSecret: "cron_secret_grace_expire_999",
    intervalMs: 60_000,
    timeoutMs: 10_000,
    shutdownGraceMs: 40,
    maxRetries: 2,
    maxTicks: 5,
    onLog: (entry) => graceLogs.push(entry),
    fetchImpl: async (_url, init) => {
      graceFetchCalls += 1;
      // Deferred promise لا يُحرَّر يدوياً؛ يتحرر فقط عند abort() بعد انتهاء shutdownGraceMs
      return new Promise((_resolve, reject) => {
        init.signal.addEventListener(
          "abort",
          () => {
            abortObserved = true;
            const e = new Error("Aborted on shutdown grace expiry");
            e.name = "AbortError";
            reject(e);
          },
          { once: true }
        );
      });
    },
  });

  const tGraceStart = Date.now();
  const graceLoopPromise = runnerGraceTimeout.startLoop();
  await new Promise((r) => setTimeout(r, 15));
  runnerGraceTimeout.stop();
  const summaryGrace = await graceLoopPromise;
  const graceElapsed = Date.now() - tGraceStart;

  assert.equal(summaryGrace.stopped, true);
  assert.equal(summaryGrace.timedOutOnShutdown, true);
  assert.equal(summaryGrace.ambiguous, true);
  assert.equal(abortObserved, true);
  assert.equal(graceFetchCalls, 1, "يجب عدم إعادة إرسال الطلب غير المحسوم عند الإيقاف");
  assert.equal(graceElapsed < 500, true, `يجب أن تنتهي مهلة shutdownGraceMs سريعاً (${graceElapsed}ms)`);
  assert.equal(
    graceLogs.some((l) => l.outcome === "shutdown_grace_expired_ambiguous" && l.ambiguous === true),
    true
  );
  assert.equal(JSON.stringify(graceLogs).includes("cron_secret_grace_expire_999"), false);

  // ج) اختبار SIGINT منفرداً
  const runnerSigInt = schedulerMod.createSchedulerRunner({
    baseUrl: "https://balaghni-preview-zagrona.vercel.app",
    cronSecret: "cron_secret_sigint_test",
    intervalMs: 60_000,
    onLog: () => {},
    fetchImpl: async () => new Response(JSON.stringify({ ok: true }), { status: 200 }),
  });
  process.once("SIGINT", () => runnerSigInt.stop());
  process.emit("SIGINT");
  assert.equal(runnerSigInt.isStopping(), true);
  assert.equal(await runnerSigInt.runTick(), null);

  // د) اختبار SIGTERM منفرداً
  const runnerSigTerm = schedulerMod.createSchedulerRunner({
    baseUrl: "https://balaghni-preview-zagrona.vercel.app",
    cronSecret: "cron_secret_sigterm_test",
    intervalMs: 60_000,
    onLog: () => {},
    fetchImpl: async () => new Response(JSON.stringify({ ok: true }), { status: 200 }),
  });
  process.once("SIGTERM", () => runnerSigTerm.stop());
  process.emit("SIGTERM");
  assert.equal(runnerSigTerm.isStopping(), true);
  assert.equal(await runnerSigTerm.runTick(), null);
});

await runTest("2.4 احترام cycleBudgetMs، احتساب Backoff، تقييد Timeout للمحاولة الأولى والتالية، ومنع إعادة timeout_ambiguous", async () => {
  // أ) تقييد المحاولة الأولى بـ cycleBudgetMs (timeoutMs=10_000 لكن cycleBudgetMs=60)
  let firstAttemptElapsed = 0;
  let callsA = 0;
  const tStartA = Date.now();
  const resA = await schedulerMod.runSingleWorkerTrigger({
    baseUrl: "https://balaghni-preview-zagrona.vercel.app",
    cronSecret: "cron_secret_budget_a",
    timeoutMs: 10_000,
    cycleBudgetMs: 60,
    maxRetries: 2,
    fetchImpl: async (_url, init) => {
      callsA += 1;
      return new Promise((_resolve, reject) => {
        init.signal.addEventListener("abort", () => {
          firstAttemptElapsed = Date.now() - tStartA;
          const e = new Error("The operation was aborted");
          e.name = "AbortError";
          reject(e);
        });
      });
    },
  });
  assert.equal(resA.ok, false);
  assert.equal(resA.outcome, "timeout_ambiguous");
  assert.equal(resA.ambiguous, true);
  assert.equal(resA.attempts, 1, "يجب عدم إعادة محاولة timeout_ambiguous تلقائياً");
  assert.equal(callsA, 1);
  assert.equal(firstAttemptElapsed < 400, true, `يجب تقييد Timeout المحاولة الأولى بالميزانية (${firstAttemptElapsed}ms)`);

  // ب) احتساب Backoff ضمن الميزانية: إذا كان المتبقي <= delayMs لا ينام ولا يعيد المحاولة
  let fakeNow = 0;
  let backoffSlept = 0;
  let callsB = 0;
  const resB = await schedulerMod.runSingleWorkerTrigger({
    baseUrl: "https://balaghni-preview-zagrona.vercel.app",
    cronSecret: "cron_secret_budget_b",
    timeoutMs: 5_000,
    cycleBudgetMs: 1_000,
    maxRetries: 2,
    retryBaseDelayMs: 600,
    nowImpl: () => fakeNow,
    sleepImpl: async (ms) => {
      backoffSlept += ms;
      fakeNow += ms;
    },
    fetchImpl: async () => {
      callsB += 1;
      fakeNow += 500; // استهلك 500ms؛ المتبقي 500ms <= delayMs (600ms)
      return new Response(JSON.stringify({ ok: false }), { status: 503 });
    },
  });
  assert.equal(resB.ok, false);
  assert.equal(resB.outcome, "http_5xx");
  assert.equal(callsB, 1, "يجب عدم إعادة المحاولة إذا لم يكفِ المتبقي لوقت Backoff");
  assert.equal(backoffSlept, 0);

  // ج) إذا كفى المتبقي للـ Backoff، تُقيّد المحاولة الثانية بالوقت المتبقي فعلياً
  let fakeNowC = 0;
  let callsC = 0;
  let secondAttemptTimedOut = false;
  const resC = await schedulerMod.runSingleWorkerTrigger({
    baseUrl: "https://balaghni-preview-zagrona.vercel.app",
    cronSecret: "cron_secret_budget_c",
    timeoutMs: 5_000,
    cycleBudgetMs: 800,
    maxRetries: 1,
    retryBaseDelayMs: 200,
    nowImpl: () => fakeNowC,
    sleepImpl: async (ms) => {
      fakeNowC += ms;
    },
    fetchImpl: async (_url, init) => {
      callsC += 1;
      if (callsC === 1) {
        fakeNowC += 550; // المتبقي 250ms؛ بعد sleep(200) يبقى 50ms فقط للمحاولة الثانية
        return new Response(JSON.stringify({ ok: false }), { status: 503 });
      }
      return new Promise((_resolve, reject) => {
        init.signal.addEventListener("abort", () => {
          secondAttemptTimedOut = true;
          const e = new Error("Aborted at remaining budget");
          e.name = "AbortError";
          reject(e);
        });
      });
    },
  });
  assert.equal(callsC, 2);
  assert.equal(secondAttemptTimedOut, true, "يجب تقييد Timeout المحاولة الثانية بالوقت المتبقي (~50ms)");
  assert.equal(resC.outcome, "timeout_ambiguous");
});

await runTest("2.5 fetch لا يستجيب لـ AbortSignal + مسار الإشارات في runCliMain (SIGINT/SIGTERM/إزالة المستمعين/عدم إغلاق مزدوج)", async () => {
  // أ) اختبار runCliMain مع SIGINT ثم SIGTERM والتأكد من تسجيل وإزالة المستمعين وعدم الإغلاق المزدوج
  for (const sigName of ["SIGINT", "SIGTERM"]) {
    const emitter = new EventEmitter();
    let fetchCalls = 0;
    let stopCalls = 0;
    const logs = [];

    const mainPromise = schedulerMod.runCliMain(["--loop", "--interval-ms", "60000"], {
      signalTarget: emitter,
      createRunner: (opts) => {
        const runner = schedulerMod.createSchedulerRunner(opts);
        const origStop = runner.stop;
        return {
          ...runner,
          stop: () => {
            stopCalls += 1;
            origStop();
          },
        };
      },
      runnerOptions: {
        baseUrl: "https://balaghni-preview-zagrona.vercel.app",
        cronSecret: "cron_secret_main_signals_test",
        timeoutMs: 30_000,
        shutdownGraceMs: 40,
        onLog: (e) => logs.push(e),
        fetchImpl: async () => {
          fetchCalls += 1;
          // fetch معلق تماماً ولا يستجيب لـ AbortSignal إطلاقاً
          return new Promise(() => {});
        },
      },
    });

    await new Promise((r) => setTimeout(r, 20));
    assert.equal(emitter.listenerCount("SIGINT"), 1, "يجب تسجيل مستمع SIGINT داخل runCliMain");
    assert.equal(emitter.listenerCount("SIGTERM"), 1, "يجب تسجيل مستمع SIGTERM داخل runCliMain");

    // إرسال الإشارة + إشارة ثانية للتحقق من عدم حدوث إغلاق مزدوج أو بدء دورة جديدة
    emitter.emit(sigName);
    emitter.emit(sigName);
    const summary = await mainPromise;

    assert.equal(stopCalls, 2);
    assert.equal(fetchCalls, 1, `يجب عدم بدء دورة جديدة بعد ${sigName}`);
    assert.equal(summary.stopped, true);
    assert.equal(summary.timedOutOnShutdown, true);
    assert.equal(summary.ambiguous, true);
    assert.equal(emitter.listenerCount("SIGINT"), 0, "يجب إزالة مستمع SIGINT بعد انتهاء التشغيل");
    assert.equal(emitter.listenerCount("SIGTERM"), 0, "يجب إزالة مستمع SIGTERM بعد انتهاء التشغيل");
    assert.equal(JSON.stringify(logs).includes("cron_secret_main_signals_test"), false);
  }

  // ب) عملية Node.js حقيقية مع fetch يتجاهل AbortSignal وtimeoutMs=30_000:
  // يثبت خروج العملية فوراً بعد shutdownGraceMs (40ms) دون بقاء أي مؤقت يمنع الإغلاق
  const schedulerHref = pathToFileURL(
    path.join(projectRoot, "scripts/whatsapp-fallback-scheduler.mjs")
  ).href;
  const childScript = `
    import { runCliMain } from ${JSON.stringify(schedulerHref)};
    const p = runCliMain(["--loop", "--interval-ms", "60000"], {
      runnerOptions: {
        baseUrl: "https://balaghni-preview-zagrona.vercel.app",
        cronSecret: "cron_secret_child_exit",
        timeoutMs: 30000,
        shutdownGraceMs: 40,
        onLog: () => {},
        fetchImpl: () => new Promise(() => {}),
      },
    });
    setTimeout(() => process.emit("SIGTERM"), 20);
    await p;
  `;

  const tChildStart = Date.now();
  const exitCode = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", childScript], {
      stdio: "ignore",
    });
    const watchdog = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("Child process hung due to uncleaned timeout timer"));
    }, 2000);
    child.on("exit", (code) => {
      clearTimeout(watchdog);
      resolve(code);
    });
    child.on("error", (err) => {
      clearTimeout(watchdog);
      reject(err);
    });
  });
  const childElapsed = Date.now() - tChildStart;
  assert.equal(exitCode, 0, "يجب أن تغلق عملية Node.js بنظافة بعد انتهاء مهلة الإغلاق");
  assert.equal(childElapsed < 1500, true, `يجب أن تخرج العملية فوراً دون انتظار timeoutMs=30000 (${childElapsed}ms)`);
});

// ============================================================================
// ثالثاً — اختبارات سلامة Worker
// ============================================================================

await runTest("3.1 معالجة رسالة مستحقة بعد 60 ثانية، عدم الإرسال قبل 60s، ومنع التكرار", async () => {
  const store = createWorkerMockStore();
  df.setDeliveryFallbackRpcExecutorForTest(store.executor);
  try {
    const t0 = Date.now();
    store.seedOtpSession(t0, "218911234567", "482910", "SM_DUE_1");
    let smsCalls = 0;

    // قبل 60 ثانية -> لا إرسال
    const early = await workerMod.runWhatsappFallbackWorkerCycle({
      nowMs: t0 + 30_000,
      deps: { sendOtpSms: async () => ({ ok: true, httpStatus: 200, id: "no" }) },
    });
    assert.equal(early.claimed, 0);
    assert.equal(early.sent, 0);

    // بعد 60 ثانية -> إرسال مرة واحدة
    const due = await workerMod.runWhatsappFallbackWorkerCycle({
      nowMs: t0 + 61_000,
      deps: {
        sendOtpSms: async () => {
          smsCalls += 1;
          return { ok: true, httpStatus: 200, id: "resala-ok-1" };
        },
      },
    });
    assert.equal(due.claimed, 1);
    assert.equal(due.sent, 1);

    // تشغيل ثانٍ -> لا تكرار
    const second = await workerMod.runWhatsappFallbackWorkerCycle({
      nowMs: t0 + 121_000,
      deps: {
        sendOtpSms: async () => {
          smsCalls += 1;
          return { ok: true, httpStatus: 200, id: "dup" };
        },
      },
    });
    assert.equal(second.claimed, 0);
    assert.equal(second.sent, 0);
    assert.equal(smsCalls, 1);
  } finally {
    df.setDeliveryFallbackRpcExecutorForTest(null);
  }
});

await runTest("3.2 عدم الإرسال عند تأكيد WhatsApp، الإلغاء المتأخر، وعدم إرسال OTP منتهي الصلاحية", async () => {
  const store = createWorkerMockStore();
  df.setDeliveryFallbackRpcExecutorForTest(store.executor);
  try {
    const t0 = Date.now();
    store.seedOtpSession(t0, "218911234567", "334455", "SM_DELIV_1", { whatsappStatus: "delivered" });
    store.seedOtpSession(t0, "218911234568", "998877", "SM_LATE_1");
    store.seedOtpSession(t0, "218911234569", "000111", "SM_EXPIRED_OTP", {
      sessionExpiresAtMs: t0 + 30_000,
    });

    let sentTo = [];
    const stats = await workerMod.runWhatsappFallbackWorkerCycle({
      nowMs: t0 + 61_000,
      deps: {
        sendOtpSms: async (phone) => {
          sentTo.push(phone);
          if (phone.endsWith("68")) {
            store.deliveries.get("SM_LATE_1").status = "delivered";
          }
          return { ok: true, httpStatus: 200, id: "resala-1" };
        },
      },
    });

    assert.equal(stats.lateCancelled, 1);
    assert.equal(stats.skipped, 1, "OTP المنتهي يجب تخطيه وعدم إرساله");
    assert.equal(sentTo.includes("218911234567"), false);
    assert.equal(sentTo.includes("218911234569"), false);
    assert.equal(store.deliveries.get("SM_LATE_1").sms_fallback_state, "skipped");
  } finally {
    df.setDeliveryFallbackRpcExecutorForTest(null);
  }
});

await runTest("3.3 التعامل الآمن مع 4xx و5xx وTimeout من Resala واحترام Lease 120s", async () => {
  const store = createWorkerMockStore();
  df.setDeliveryFallbackRpcExecutorForTest(store.executor);
  try {
    const t0 = Date.now();
    store.seedOtpSession(t0, "218911234567", "101010", "SM_FAIL_4XX");
    store.seedOtpSession(t0, "218911234568", "202020", "SM_FAIL_5XX");
    store.seedOtpSession(t0, "218911234569", "303030", "SM_FAIL_TIMEOUT");

    const stats = await workerMod.runWhatsappFallbackWorkerCycle({
      nowMs: t0 + 61_000,
      deps: {
        sendOtpSms: async (phone) => {
          if (phone.endsWith("67")) return { ok: false, httpStatus: 400, error: "bad_request" };
          if (phone.endsWith("68")) return { ok: false, httpStatus: 502, error: "bad_gateway" };
          return { ok: false, timedOut: true, error: "Request timed out" };
        },
      },
    });
    assert.equal(stats.failed, 1);
    assert.equal(stats.abandonedUnknown, 2);
    assert.equal(store.deliveries.get("SM_FAIL_4XX").sms_fallback_state, "failed");
    assert.equal(store.deliveries.get("SM_FAIL_5XX").sms_fallback_state, "abandoned_unknown");
    assert.equal(store.deliveries.get("SM_FAIL_TIMEOUT").sms_fallback_state, "abandoned_unknown");

    // Lease 120s منتهي -> reconciledAbandoned
    store.seedOtpSession(t0, "218911234570", "404040", "SM_LEASE_EXP", {
      smsFallbackState: "sending",
      claimToken: "stale-tok",
      claimExpiresAtMs: t0 + 180_000,
    });
    const rec = await workerMod.runWhatsappFallbackWorkerCycle({
      nowMs: t0 + 181_000,
      cleanupOnly: true,
    });
    assert.equal(rec.reconciledAbandoned, 1);
    assert.equal(store.deliveries.get("SM_LEASE_EXP").sms_fallback_state, "abandoned_unknown");
  } finally {
    df.setDeliveryFallbackRpcExecutorForTest(null);
  }
});

// ============================================================================
// رابعاً — فحص ملف GitHub Actions
// ============================================================================

await runTest("4.1 فحص YAML والشروط والصلاحيات والتوثيق في whatsapp-fallback-worker.yml", async () => {
  const wfPath = path.join(projectRoot, ".github/workflows/whatsapp-fallback-worker.yml");
  const yml = fs.readFileSync(wfPath, "utf8");
  assert.match(yml, /cron:\s*"\*\/5 \* \* \* \*"/);
  assert.match(yml, /workflow_dispatch:/);
  assert.match(yml, /permissions:\s*\n\s*contents:\s*read/);
  assert.match(yml, /concurrency:\s*\n\s*group:\s*whatsapp-fallback-worker\s*\n\s*cancel-in-progress:\s*false/);
  assert.match(yml, /if:\s*vars\.WHATSAPP_FALLBACK_WORKER_ENABLED == 'true'/);
  assert.match(yml, /INPUT_CLEANUP:\s*\$\{\{\s*inputs\.cleanup\s*\}\}/);
  assert.equal(/if\s*\[\s*"\$\{\{\s*inputs\.cleanup/.test(yml), false, "يجب تمرير المدخل عبر env لا مباشرة في run");
  assert.match(yml, /Default Branch|الفرع الافتراضي/);
  assert.match(yml, /60 ثانية/);
  assert.equal(/Bearer\s+[A-Za-z0-9]{10,}/.test(yml), false, "يمنع وجود أسرار ثابتة في Workflow");
});

const failed = results.filter((r) => r.status === "FAIL");
console.log(`\n=== WHATSAPP FALLBACK WORKER TESTS: ${results.length - failed.length}/${results.length} PASSED ===`);
if (failed.length > 0) {
  process.exit(1);
}
