import { pathToFileURL } from "node:url";

// ============================================================================
// المشغّل الخارجي الدوري لـ WhatsApp -> SMS Fallback Worker
//
// ملاحظة تشغيلية مهمة:
// فترة 60 ثانية (--loop --interval-ms 60000) هي فترة تشغيل مستهدفة (target interval)،
// وليست ضماناً زمنياً صارماً عند تعطل الخادم أو انقطاع الشبكة أو توقف نظام التشغيل.
// تعتمد سلامة عدم تكرار رسائل SMS بالكامل على الحجز الذري في قاعدة البيانات
// (FOR UPDATE SKIP LOCKED + claim_token + Lease 120s)، وليس على دقة المؤقت.
// ============================================================================

const DEFAULT_INTERVAL_MS = 60_000;
const DEFAULT_TIMEOUT_MS = 55_000;
const DEFAULT_MAX_RETRIES = 1;
const DEFAULT_RETRY_BASE_DELAY_MS = 1_500;
const DEFAULT_SHUTDOWN_GRACE_MS = 10_000;
const WORKER_PATH = "/api/worker/whatsapp-fallback";

const DNS_ERROR_CODES = new Set(["ENOTFOUND", "EAI_AGAIN", "EAI_FAIL", "ENODATA"]);
const NETWORK_ERROR_CODES = new Set([
  "ECONNRESET",
  "ECONNREFUSED",
  "ETIMEDOUT",
  "EPIPE",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "UND_ERR_SOCKET",
]);

export function sanitizeSchedulerError(message, secrets = []) {
  let out = String(message || "unknown_error");
  for (const s of secrets) {
    const val = String(s || "").trim();
    if (val) {
      out = out.split(val).join("[REDACTED]");
    }
  }
  out = out.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [REDACTED]");
  return out.slice(0, 300);
}

export function classifyFetchError(err) {
  const e = err && typeof err === "object" ? err : {};
  const cause = e.cause && typeof e.cause === "object" ? e.cause : {};
  const code = String(e.code || cause.code || "").trim();
  const name = String(e.name || "").trim();

  if (name === "AbortError" || code === "ABORT_ERR") {
    return {
      outcome: "timeout_ambiguous",
      ambiguous: true,
      retryable: false, // لا تفترض أن الخادم لم ينفذ الطلب؛ لا تعاود الإرسال تلقائياً
      errorCode: "ABORT_TIMEOUT",
    };
  }
  if (DNS_ERROR_CODES.has(code)) {
    return {
      outcome: "dns_error",
      ambiguous: false,
      retryable: true,
      errorCode: code,
    };
  }
  if (NETWORK_ERROR_CODES.has(code) || /fetch failed|network/i.test(String(e.message || ""))) {
    // إذا انقطع الاتصال بعد إرسال الطلب، قد يكون الخادم قد استلم الطلب؛ الحجز الذري يحمي من التكرار
    return {
      outcome: "network_error_ambiguous",
      ambiguous: true,
      retryable: true,
      errorCode: code || "NETWORK_ERROR",
    };
  }
  return {
    outcome: "request_error",
    ambiguous: false,
    retryable: false,
    errorCode: code || "REQUEST_ERROR",
  };
}

export function validateWorkerBaseUrl(rawUrl) {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed) {
    throw new Error("WORKER_BASE_URL (or APP_URL) is required.");
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("WORKER_BASE_URL is not a valid URL.");
  }

  const isLocalHttp =
    parsed.protocol === "http:" &&
    (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost");
  if (parsed.protocol !== "https:" && !isLocalHttp) {
    throw new Error(
      "WORKER_BASE_URL must use https:// (or http://localhost / http://127.0.0.1 for local testing)."
    );
  }

  parsed.pathname = parsed.pathname.replace(/\/+$/, "");
  parsed.search = "";
  parsed.hash = "";
  return parsed.toString().replace(/\/+$/, "");
}

export function buildWorkerTriggerRequest(options) {
  const cronSecret = String(options?.cronSecret || "").trim();
  if (!cronSecret) {
    throw new Error("CRON_SECRET is required (fail-closed).");
  }

  const baseUrl = validateWorkerBaseUrl(options?.baseUrl);
  const url = new URL(`${baseUrl}${WORKER_PATH}`);
  if (options?.cleanup) {
    url.searchParams.set("cleanup", "true");
  }

  const headers = {
    Authorization: `Bearer ${cronSecret}`,
    Accept: "application/json",
  };

  const bypassSecret = String(options?.bypassSecret || "").trim();
  if (bypassSecret) {
    headers["x-vercel-protection-bypass"] = bypassSecret;
  }

  return {
    url: url.toString(),
    method: "POST",
    headers,
  };
}

export async function executeSingleAttempt(options = {}) {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== "function") {
    throw new Error("fetch implementation is required.");
  }

  const timeoutMs = Math.max(1, Number(options.timeoutMs ?? DEFAULT_TIMEOUT_MS));
  const cronSecret = options.cronSecret ?? process.env.CRON_SECRET;
  const bypassSecret =
    options.bypassSecret ?? process.env.VERCEL_AUTOMATION_BYPASS_SECRET;

  const req = buildWorkerTriggerRequest({
    baseUrl: options.baseUrl ?? process.env.WORKER_BASE_URL ?? process.env.APP_URL,
    cronSecret,
    bypassSecret,
    cleanup: Boolean(options.cleanup),
  });

  const controller = new AbortController();
  const externalSignal = options.abortSignal;
  let timer = null;
  let rejectExternalAbort = null;

  const externalAbortPromise = externalSignal
    ? new Promise((_resolve, reject) => {
        rejectExternalAbort = reject;
      })
    : null;

  const onExternalAbort = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    controller.abort();
    if (rejectExternalAbort) {
      const err = new Error("Aborted on shutdown grace expiry");
      err.name = "AbortError";
      rejectExternalAbort(err);
      rejectExternalAbort = null;
    }
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      onExternalAbort();
    } else {
      externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }
  }

  if (!externalSignal?.aborted) {
    timer = setTimeout(() => controller.abort(), timeoutMs);
  }

  try {
    const fetchPromise = fetchImpl(req.url, {
      method: req.method,
      headers: req.headers,
      signal: controller.signal,
    });
    // منع تسرب رفض متأخر إذا تجاهل fetch الإلغاء ثم رُفض لاحقاً
    if (externalAbortPromise) {
      fetchPromise.catch(() => {});
    }

    const res = externalAbortPromise
      ? await Promise.race([fetchPromise, externalAbortPromise])
      : await fetchPromise;

    let body = null;
    let jsonValid = true;
    try {
      body = await res.json();
    } catch {
      body = null;
      jsonValid = false;
    }

    if (res.status >= 400 && res.status < 500) {
      return {
        ok: false,
        outcome: "http_4xx",
        retryable: false,
        ambiguous: false,
        httpStatus: res.status,
        stats: null,
        error: sanitizeSchedulerError(
          (body && typeof body.error === "string" && body.error) || `HTTP ${res.status}`,
          [cronSecret, bypassSecret]
        ),
      };
    }

    if (res.status >= 500) {
      return {
        ok: false,
        outcome: "http_5xx",
        retryable: true,
        ambiguous: true,
        httpStatus: res.status,
        stats: null,
        error: sanitizeSchedulerError(
          (body && typeof body.error === "string" && body.error) || `HTTP ${res.status}`,
          [cronSecret, bypassSecret]
        ),
      };
    }

    if (!jsonValid || !body || typeof body !== "object" || typeof body.ok !== "boolean") {
      return {
        ok: false,
        outcome: "invalid_json",
        retryable: false,
        ambiguous: true,
        httpStatus: res.status,
        stats: null,
        error: "invalid_worker_json_response",
      };
    }

    const ok = res.ok && body.ok === true;
    return {
      ok,
      outcome: ok ? "ok" : "worker_failed",
      retryable: !ok,
      ambiguous: false,
      httpStatus: res.status,
      stats: {
        cleanupOnly: Boolean(body.cleanupOnly),
        claimed: Number(body.claimed ?? 0),
        sent: Number(body.sent ?? 0),
        failed: Number(body.failed ?? 0),
        skipped: Number(body.skipped ?? 0),
        abandonedUnknown: Number(body.abandonedUnknown ?? 0),
        lateCancelled: Number(body.lateCancelled ?? 0),
        reconciledAbandoned: Number(body.reconciledAbandoned ?? 0),
        purgedTracking: Number(body.purgedTracking ?? 0),
        purgedOtp: Number(body.purgedOtp ?? 0),
        budgetStopped: Boolean(body.budgetStopped),
        error:
          typeof body.error === "string"
            ? sanitizeSchedulerError(body.error, [cronSecret, bypassSecret])
            : undefined,
      },
    };
  } catch (err) {
    const classified = classifyFetchError(err);
    return {
      ok: false,
      outcome: classified.outcome,
      retryable: classified.retryable,
      ambiguous: classified.ambiguous,
      httpStatus: 0,
      errorCode: classified.errorCode,
      stats: null,
      error: sanitizeSchedulerError(
        err instanceof Error ? err.message : String(err),
        [cronSecret, bypassSecret]
      ),
    };
  } finally {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (externalSignal) {
      externalSignal.removeEventListener("abort", onExternalAbort);
    }
  }
}

export async function runSingleWorkerTrigger(options = {}) {
  const maxRetries = Math.max(0, Math.min(Number(options.maxRetries ?? DEFAULT_MAX_RETRIES), 3));
  const retryBaseDelayMs = Math.max(0, Number(options.retryBaseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS));
  const timeoutMs = Math.max(1, Number(options.timeoutMs ?? DEFAULT_TIMEOUT_MS));
  const cycleBudgetMs = Math.max(0, Number(options.cycleBudgetMs ?? timeoutMs + 10_000));
  const sleepImpl = options.sleepImpl ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const nowImpl = options.nowImpl ?? (() => Date.now());
  const isStopping = options.isStopping ?? (() => false);

  const startedAt = nowImpl();
  let lastResult = null;
  let attempts = 0;

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    if (attempt > 0) {
      if (isStopping()) break;
      const delayMs = retryBaseDelayMs * Math.pow(2, attempt - 1);
      const remainingBeforeBackoff = cycleBudgetMs - (nowImpl() - startedAt);
      // احتساب وقت Backoff ضمن الميزانية والتأكد من بقاء وقت كافٍ للمحاولة التالية
      if (remainingBeforeBackoff <= delayMs) {
        break;
      }
      await sleepImpl(delayMs);
      if (isStopping()) break;
    }

    const remainingForAttempt = cycleBudgetMs - (nowImpl() - startedAt);
    if (remainingForAttempt <= 0) {
      if (!lastResult) {
        lastResult = {
          ok: false,
          outcome: "cycle_budget_exhausted",
          retryable: false,
          ambiguous: false,
          httpStatus: 0,
          stats: null,
          error: "cycle_budget_exhausted",
        };
      }
      break;
    }

    // تقييد Timeout للمحاولة بحيث لا يتجاوز الوقت المتبقي في ميزانية الدورة (بما فيها المحاولة الأولى)
    const boundedTimeoutMs = Math.min(timeoutMs, remainingForAttempt);

    attempts += 1;
    lastResult = await executeSingleAttempt({
      ...options,
      timeoutMs: boundedTimeoutMs,
    });

    if (lastResult.ok || !lastResult.retryable) {
      break;
    }
    if (lastResult.outcome === "timeout_ambiguous") {
      break;
    }
  }

  return {
    ...lastResult,
    attempts,
  };
}

export function createSchedulerRunner(options = {}) {
  const intervalMs = Math.max(5_000, Number(options.intervalMs ?? DEFAULT_INTERVAL_MS));
  const timeoutMs = Math.max(1_000, Number(options.timeoutMs ?? DEFAULT_TIMEOUT_MS));
  const cycleBudgetMs =
    options.cycleBudgetMs !== undefined
      ? Math.max(1, Number(options.cycleBudgetMs))
      : Math.min(timeoutMs + 10_000, Math.max(timeoutMs, intervalMs - 1_000));
  const shutdownGraceMs = Math.max(
    10,
    Number(options.shutdownGraceMs ?? DEFAULT_SHUTDOWN_GRACE_MS)
  );
  const nowImpl = options.nowImpl ?? (() => Date.now());
  const sleepImpl = options.sleepImpl ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const onLog =
    options.onLog ??
    ((entry) => {
      if (entry.ok) console.log(JSON.stringify(entry));
      else console.error(JSON.stringify(entry));
    });

  let stopping = false;
  let inFlightPromise = null;
  let activeSleepTimer = null;
  let activeSleepResolve = null;
  let stopResolve = null;
  const stopPromise = new Promise((resolve) => {
    stopResolve = resolve;
  });
  const graceAbortController = new AbortController();

  const stop = () => {
    if (stopping) return;
    stopping = true;
    if (activeSleepTimer) {
      clearTimeout(activeSleepTimer);
      activeSleepTimer = null;
    }
    if (activeSleepResolve) {
      const resolve = activeSleepResolve;
      activeSleepResolve = null;
      resolve();
    }
    if (stopResolve) {
      const resolve = stopResolve;
      stopResolve = null;
      resolve("stopped");
    }
  };

  const interruptibleSleep = (ms) => {
    if (stopping || ms <= 0) return Promise.resolve();
    if (options.sleepImpl) {
      return Promise.race([sleepImpl(ms), stopPromise]);
    }
    return new Promise((resolve) => {
      activeSleepResolve = resolve;
      activeSleepTimer = setTimeout(() => {
        activeSleepTimer = null;
        activeSleepResolve = null;
        resolve();
      }, ms);
    });
  };

  async function runTick() {
    if (stopping || inFlightPromise) return null;
    const p = (async () => {
      try {
        const res = await runSingleWorkerTrigger({
          ...options,
          timeoutMs,
          cycleBudgetMs,
          abortSignal: graceAbortController.signal,
          isStopping: () => stopping,
        });
        onLog({
          ts: new Date(nowImpl()).toISOString(),
          ok: res.ok,
          outcome: res.outcome,
          httpStatus: res.httpStatus,
          attempts: res.attempts,
          ambiguous: Boolean(res.ambiguous),
          stats: res.stats,
          error: res.ok ? undefined : res.error,
        });
        return res;
      } catch (err) {
        const safeMsg = sanitizeSchedulerError(
          err instanceof Error ? err.message : String(err),
          [
            options.cronSecret ?? process.env.CRON_SECRET,
            options.bypassSecret ?? process.env.VERCEL_AUTOMATION_BYPASS_SECRET,
          ]
        );
        onLog({
          ts: new Date(nowImpl()).toISOString(),
          ok: false,
          outcome: "fatal_config_or_runtime_error",
          error: safeMsg,
        });
        return { ok: false, outcome: "fatal_config_or_runtime_error", error: safeMsg };
      } finally {
        inFlightPromise = null;
      }
    })();
    inFlightPromise = p;
    return p;
  }

  async function startLoop() {
    let ticks = 0;
    let timedOutOnShutdown = false;
    let shutdownAmbiguous = false;
    const maxTicks = options.maxTicks ?? Infinity;

    while (!stopping && ticks < maxTicks) {
      const tickStart = nowImpl();
      const tickPromise = runTick();
      const raceWinner = await Promise.race([
        tickPromise.then(() => "tick_done"),
        stopPromise,
      ]);

      if (raceWinner === "stopped" || stopping) {
        if (raceWinner === "tick_done") {
          ticks += 1;
        }
        break;
      }

      ticks += 1;
      if (stopping || ticks >= maxTicks) break;
      const elapsed = Math.max(0, nowImpl() - tickStart);
      const waitMs = Math.max(0, intervalMs - elapsed);
      await interruptibleSleep(waitMs);
    }

    if (inFlightPromise) {
      let graceTimer = null;
      const gracePromise = new Promise((resolve) => {
        graceTimer = setTimeout(() => resolve("grace_expired"), shutdownGraceMs);
      });

      const pending = inFlightPromise;
      const outcome = await Promise.race([
        pending.then(() => "completed"),
        gracePromise,
      ]);

      if (graceTimer) {
        clearTimeout(graceTimer);
        graceTimer = null;
      }

      if (outcome === "grace_expired") {
        timedOutOnShutdown = true;
        shutdownAmbiguous = true;
        // إنهاء الطلب المعلّق دون إعادة إرسال، وتسجيله كحالة غير محسومة
        graceAbortController.abort();
        pending.catch(() => {});
        inFlightPromise = null;
        onLog({
          ts: new Date(nowImpl()).toISOString(),
          ok: false,
          outcome: "shutdown_grace_expired_ambiguous",
          ambiguous: true,
          error: "shutdown_grace_timeout_in_flight_request_ambiguous",
        });
      } else {
        ticks += 1;
      }
    }

    return {
      ticks,
      stopped: stopping,
      timedOutOnShutdown,
      ambiguous: shutdownAmbiguous,
    };
  }

  return {
    stop,
    runTick,
    startLoop,
    isStopping: () => stopping,
  };
}

function parseCliArgs(argv) {
  const args = {
    loop: argv.includes("--loop"),
    once: argv.includes("--once") || !argv.includes("--loop"),
    cleanup: argv.includes("--cleanup"),
    intervalMs: DEFAULT_INTERVAL_MS,
    timeoutMs: DEFAULT_TIMEOUT_MS,
  };

  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--interval-ms" && argv[i + 1]) {
      const n = Number(argv[i + 1]);
      if (Number.isFinite(n) && n >= 5_000) args.intervalMs = n;
    }
    if (argv[i] === "--timeout-ms" && argv[i + 1]) {
      const n = Number(argv[i + 1]);
      if (Number.isFinite(n) && n >= 1_000) args.timeoutMs = n;
    }
  }
  return args;
}

export async function runCliMain(argv = process.argv.slice(2), deps = {}) {
  const cli = parseCliArgs(argv);
  const signalTarget = deps.signalTarget ?? process;
  const createRunner = deps.createRunner ?? createSchedulerRunner;
  const exit = deps.exit ?? ((code) => process.exit(code));

  const runner = createRunner({
    ...(deps.runnerOptions || {}),
    cleanup: cli.cleanup,
    intervalMs: cli.intervalMs,
    timeoutMs: cli.timeoutMs,
  });

  if (!cli.loop) {
    const res = await runner.runTick();
    exit(res && res.ok ? 0 : 1);
    return res;
  }

  const handleSignal = () => {
    runner.stop();
  };
  signalTarget.on("SIGINT", handleSignal);
  signalTarget.on("SIGTERM", handleSignal);

  try {
    return await runner.startLoop();
  } finally {
    signalTarget.off("SIGINT", handleSignal);
    signalTarget.off("SIGTERM", handleSignal);
  }
}

async function main() {
  await runCliMain(process.argv.slice(2));
}

const isEntrypoint =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntrypoint) {
  main();
}
