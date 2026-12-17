import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { registerHooks } from "node:module";
import { pathToFileURL } from "node:url";

// أسرار اختبارية معزولة داخل الذاكرة فقط — بدون اتصال بأي خدمة أو قاعدة بيانات حقيقية
process.env.SESSION_HMAC_SECRET = crypto.randomBytes(32).toString("hex");
process.env.ADMIN_AUTH_SECRET = crypto.randomBytes(32).toString("hex");
process.env.NEXT_PUBLIC_SUPABASE_URL = "https://balaghni-unit-test.supabase.co";
process.env.SUPABASE_SERVICE_ROLE_KEY = "unit-test-service-role-key";
delete process.env.SESSION_HMAC_SECRET_PREVIOUS;
delete process.env.VERCEL_ENV;

const projectRoot = process.cwd();

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "next/server") {
      return nextResolve("next/server.js", context);
    }
    if (specifier.startsWith("@/")) {
      const base = path.join(projectRoot, "src", specifier.slice(2));
      for (const candidate of [
        base,
        `${base}.ts`,
        `${base}.tsx`,
        path.join(base, "index.ts"),
      ]) {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return nextResolve(pathToFileURL(candidate).href, context);
        }
      }
    }
    return nextResolve(specifier, context);
  },
});

const { NextRequest } = await import("next/server");
const subRules = await import("@/lib/subscription-rules");
const packagesMod = await import("@/lib/packages");
const paymentsMod = await import("@/lib/payments");
const expiryNotifMod = await import("@/lib/subscription-expiry-notifications");
const notifGuardMod = await import("@/lib/twilio-preview-guard");
const rateLimiterMod = await import("@/lib/rate-limiter");
const secTokensMod = await import("@/lib/security-tokens");
const nonceMod = await import("@/lib/nonce-consumption");
const supaClientMod = await import("@/lib/supabase/client");
const lifecycleMod = await import("@/lib/lifecycle-service");
const ordersRoute = await import("@/app/api/orders/route");
const activateOnlineRoute = await import(
  "@/app/api/stickers/[code]/activate-online/route"
);
const verifyPinRoute = await import("@/app/api/tags/[tagCode]/verify-pin/route");
const resetPinRoute = await import("@/app/api/auth/reset-pin/route");
const dashboardRoute = await import("@/app/api/dashboard/route");

const STORE_PATHS = [
  path.join(projectRoot, "src/data/local-tags-store.json"),
  path.join(projectRoot, "src/data/local-admin-store.json"),
  path.join(projectRoot, "src/data/local-lifecycle-store.json"),
];

const storeSnapshots = new Map();
for (const p of STORE_PATHS) {
  if (fs.existsSync(p)) {
    storeSnapshots.set(p, fs.readFileSync(p, "utf8"));
  } else {
    storeSnapshots.set(p, null);
  }
}

const originalFetch = globalThis.fetch;
// حجب أي اتصال شبكة خارجي أثناء الاختبار وتوفير محاكي ذاكرة لجدول admin_profiles عند الحاجة
const mockAdminProfiles = new Map();
globalThis.fetch = async (input, init) => {
  const url = String(typeof input === "string" ? input : input?.url || "");
  if (url.startsWith("https://balaghni-unit-test.supabase.co/rest/v1/admin_profiles")) {
    const parsedUrl = new URL(url);
    const idParam = parsedUrl.searchParams.get("id");
    const phoneParam = parsedUrl.searchParams.get("phone");
    const targetId = idParam?.startsWith("eq.") ? idParam.slice(3) : null;
    const targetPhone = phoneParam?.startsWith("eq.") ? phoneParam.slice(3) : null;
    let found = null;
    for (const row of mockAdminProfiles.values()) {
      if (targetId && row.id === targetId) {
        found = row;
        break;
      }
      if (targetPhone && row.phone === targetPhone) {
        found = row;
        break;
      }
    }
    const acceptHeader =
      init?.headers && typeof init.headers === "object"
        ? String(
            init.headers.Accept ||
              init.headers.accept ||
              (typeof init.headers.get === "function"
                ? init.headers.get("accept")
                : "") ||
              ""
          )
        : "";
    const wantsSingleObject = acceptHeader.includes(
      "application/vnd.pgrst.object+json"
    );
    const body = wantsSingleObject ? found : found ? [found] : [];
    return new Response(JSON.stringify(body), {
      status: wantsSingleObject && !found ? 406 : 200,
      headers: { "content-type": "application/json" },
    });
  }

  if (url.startsWith("https://balaghni-unit-test.supabase.co/rest/v1/tags")) {
    return new Response(JSON.stringify([]), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }

  return new Response(
    JSON.stringify({ message: "offline_unit_test_blocked_external_fetch" }),
    { status: 503, headers: { "content-type": "application/json" } }
  );
};

const results = [];
async function runTest(category, name, fn) {
  try {
    await fn();
    results.push({ category, name, status: "PASS" });
    console.log(`✅ [${category}] PASS: ${name}`);
  } catch (err) {
    results.push({
      category,
      name,
      status: "FAIL",
      error: err instanceof Error ? err.message : String(err),
    });
    console.error(
      `❌ [${category}] FAIL: ${name} -> ${
        err instanceof Error ? err.message : String(err)
      }`
    );
  }
}

try {
  // =========================================================================
  // 1. الاشتراكات (شهري 10 د.ل / 30 يوماً، سنوي 99 د.ل / 365 يوماً، التحويل الفوري)
  // =========================================================================
  await runTest(
    "Subscriptions",
    "Monthly (10 LYD / 30d), Yearly (99 LYD / 365d), and Gift (0 LYD / 30d) specs",
    async () => {
      assert.equal(subRules.SUBSCRIPTION_PLANS.monthly.priceLyd, 10);
      assert.equal(subRules.SUBSCRIPTION_PLANS.monthly.durationDays, 30);
      assert.equal(subRules.SUBSCRIPTION_PLANS.monthly.manualRenewalOnly, true);
      assert.equal(subRules.SUBSCRIPTION_PLANS.monthly.refundable, false);

      assert.equal(subRules.SUBSCRIPTION_PLANS.yearly.priceLyd, 99);
      assert.equal(subRules.SUBSCRIPTION_PLANS.yearly.durationDays, 365);
      assert.equal(subRules.SUBSCRIPTION_PLANS.yearly.manualRenewalOnly, true);
      assert.equal(subRules.SUBSCRIPTION_PLANS.yearly.refundable, false);

      assert.equal(subRules.SUBSCRIPTION_PLANS.gift.priceLyd, 0);
      assert.equal(subRules.SUBSCRIPTION_PLANS.gift.durationDays, 30);

      assert.equal(packagesMod.getPackagePriceLyd("monthly"), 10);
      assert.equal(packagesMod.getPackageDurationDays("monthly"), 30);
      assert.equal(packagesMod.getPackagePriceLyd("yearly"), 99);
      assert.equal(packagesMod.getPackageDurationDays("yearly"), 365);

      const mWin = subRules.computeSubscriptionWindow(
        "monthly",
        "2026-01-01T00:00:00.000Z"
      );
      assert.equal(mWin.expiresAt, "2026-01-31T00:00:00.000Z");

      const yWin = subRules.computeSubscriptionWindow(
        "yearly",
        "2026-01-01T00:00:00.000Z"
      );
      assert.equal(yWin.expiresAt, "2027-01-01T00:00:00.000Z");
    }
  );

  await runTest(
    "Subscriptions",
    "Immediate switch to yearly ends existing subscription immediately with 0 carry-over and 0 proration",
    async () => {
      const sw = subRules.computeImmediateSwitchToYearly({
        currentExpiresAt: "2026-02-20T00:00:00.000Z",
        nowIso: "2026-02-02T12:00:00.000Z",
      });
      assert.equal(sw.planId, "yearly");
      assert.equal(sw.priceLyd, 99);
      assert.equal(sw.durationDays, 365);
      assert.equal(sw.previousSubscriptionEndedAt, "2026-02-02T12:00:00.000Z");
      assert.equal(sw.forfeitedRemainingDays, 18);
      assert.equal(sw.carryOverDays, 0);
      assert.equal(sw.proratedCreditLyd, 0);
      assert.equal(sw.startsAt, "2026-02-02T12:00:00.000Z");
      assert.equal(sw.expiresAt, "2027-02-02T12:00:00.000Z");
    }
  );

  // =========================================================================
  // 2. وسائل الدفع (قابلة للتوسع وفشل مغلق دون مزود معتمد)
  // =========================================================================
  await runTest(
    "Payments",
    "Extensible payment methods fail closed when no provider adapter is registered",
    async () => {
      const ids = paymentsMod.PAYMENT_METHODS.map((m) => m.id);
      assert.deepEqual(ids, [
        "cash",
        "bank_card",
        "bank_transfer",
        "other_service",
      ]);

      for (const methodId of ["bank_card", "bank_transfer", "other_service"]) {
        const res = await paymentsMod.verifyExternalPaymentConfirmation({
          methodId,
          paymentReference: "FAKE-REF-1",
          expectedAmountLyd: 99,
        });
        assert.equal(res.confirmed, false);
        assert.equal(res.code, "PAYMENT_PROVIDER_PENDING");
      }

      paymentsMod.registerPaymentProviderAdapter({
        id: "test-libya-card-adapter",
        methodId: "bank_card",
        async verifyPayment({ paymentReference, expectedAmountLyd }) {
          if (paymentReference === "OK-99" && expectedAmountLyd === 99) {
            return { confirmed: true, transactionId: "TXN-OK-99" };
          }
          return { confirmed: false, error: "declined" };
        },
      });
      try {
        const okRes = await paymentsMod.verifyExternalPaymentConfirmation({
          methodId: "bank_card",
          paymentReference: "OK-99",
          expectedAmountLyd: 99,
        });
        assert.equal(okRes.confirmed, true);
        assert.equal(okRes.code, "PROVIDER_CONFIRMED");
        assert.equal(okRes.transactionId, "TXN-OK-99");
      } finally {
        paymentsMod.unregisterPaymentProviderAdapterForTest("bank_card");
      }

      const afterReset = await paymentsMod.verifyExternalPaymentConfirmation({
        methodId: "bank_card",
        paymentReference: "OK-99",
        expectedAmountLyd: 99,
      });
      assert.equal(afterReset.confirmed, false);
      assert.equal(afterReset.code, "PAYMENT_PROVIDER_PENDING");
    }
  );

  await runTest(
    "Payments",
    "POST /api/orders & /api/stickers/[code]/activate-online fail closed (501) without configured provider",
    async () => {
      rateLimiterMod.setRateLimitRpcExecutorForTest(async () => ({
        data: [{ allowed: true, remaining: 4, reset_ms: 0 }],
        error: null,
      }));
      nonceMod.setNonceConsumptionRpcExecutorForTest(async () => ({
        data: true,
        error: null,
      }));
      try {
        const otpProofOrder = secTokensMod.createOtpProofToken("0911112233");
        const orderReq = new Request("http://127.0.0.1:3000/api/orders", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-forwarded-for": "127.0.0.1",
          },
          body: JSON.stringify({
            customerName: "نزار التجريبي",
            customerPhone: "0911112233",
            city: "طرابلس",
            address: "حي الأندلس",
            packageType: "monthly",
            quantity: 2,
            paymentMethod: "bank_card",
            otpProofToken: otpProofOrder,
          }),
        });
        const orderRes = await ordersRoute.POST(orderReq);
        assert.equal(orderRes.status, 501);
        const orderBody = await orderRes.json();
        assert.equal(orderBody.ok, false);
        assert.equal(orderBody.paymentProviderPending, true);

        const otpProofActivate = secTokensMod.createOtpProofToken("0911112233");
        const activateReq = new Request(
          "http://127.0.0.1:3000/api/stickers/LY-TEST-1111/activate-online",
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-forwarded-for": "127.0.0.1",
            },
            body: JSON.stringify({
              planType: "yearly",
              paymentMethod: "bank_transfer",
              phone: "0911112233",
              otpProofToken: otpProofActivate,
            }),
          }
        );
        const activateRes = await activateOnlineRoute.POST(activateReq, {
          params: Promise.resolve({ code: "LY-TEST-1111" }),
        });
        assert.equal(activateRes.status, 501);
        const activateBody = await activateRes.json();
        assert.equal(activateBody.ok, false);
        assert.equal(activateBody.paymentProviderPending, true);
      } finally {
        rateLimiterMod.setRateLimitRpcExecutorForTest(null);
        nonceMod.setNonceConsumptionRpcExecutorForTest(null);
      }
    }
  );

  // =========================================================================
  // 3. الهدايا (شهر واحد) والصلاحيات المرنة للمشرفين الفرعيين
  // =========================================================================
  await runTest(
    "RBAC",
    "Flexible sub-admin permissions preserve empty [], arbitrary owner keys, and strictly block ungranted gifts/admin actions",
    async () => {
      assert.deepEqual(supaClientMod.parsePermissionsFromDb({}), []);
      assert.deepEqual(
        supaClientMod.parsePermissionsFromDb({ must_change_password: true }),
        []
      );
      const serialized = supaClientMod.serializePermissionsForDb(
        ["issue_gifts", "verify_bank_transfer"],
        false
      );
      assert.equal(serialized.issue_gifts, true);
      assert.equal(serialized.verify_bank_transfer, true);
      assert.deepEqual(supaClientMod.parsePermissionsFromDb(serialized).sort(), [
        "issue_gifts",
        "verify_bank_transfer",
      ]);

      mockAdminProfiles.clear();
      mockAdminProfiles.set("owner-1", {
        id: "owner-1",
        full_name: "مالك المنصة",
        username: "owner",
        phone: "0910000001",
        role: "SUPER_ADMIN",
        permissions: {},
        pin_hash: supaClientMod.hashAdminPinScrypt("Owner@123"),
        passkey_credential_id: null,
        is_active: true,
      });
      mockAdminProfiles.set("sub-tags-only", {
        id: "sub-tags-only",
        full_name: "مشرف ملصقات",
        username: "subtags",
        phone: "0910000002",
        role: "OPERATIONS_ADMIN",
        permissions: { manage_tags: true },
        pin_hash: supaClientMod.hashAdminPinScrypt("Sub@123"),
        passkey_credential_id: null,
        is_active: true,
      });
      mockAdminProfiles.set("sub-gifts", {
        id: "sub-gifts",
        full_name: "مشرف هدايا",
        username: "subgifts",
        phone: "0910000003",
        role: "OPERATIONS_ADMIN",
        permissions: { issue_gifts: true },
        pin_hash: supaClientMod.hashAdminPinScrypt("Sub@123"),
        passkey_credential_id: null,
        is_active: true,
      });

      const ownerToken = supaClientMod.createAdminSessionToken({
        id: "owner-1",
        phone: "0910000001",
        role: "SUPER_ADMIN",
        fullName: "مالك المنصة",
      });
      const tagsOnlyToken = supaClientMod.createAdminSessionToken({
        id: "sub-tags-only",
        phone: "0910000002",
        role: "OPERATIONS_ADMIN",
        fullName: "مشرف ملصقات",
      });
      const giftsToken = supaClientMod.createAdminSessionToken({
        id: "sub-gifts",
        phone: "0910000003",
        role: "OPERATIONS_ADMIN",
        fullName: "مشرف هدايا",
      });

      // Owner allowed everywhere
      assert.equal(
        (await supaClientMod.verifyAdminActionPermission(ownerToken, "reset_owner_security")).authorized,
        true
      );
      assert.equal(
        (await supaClientMod.verifyAdminActionPermission(ownerToken, "reset_vendor_pin")).authorized,
        true
      );
      assert.equal(
        (await supaClientMod.verifyAdminActionPermission(ownerToken, "issue_gifts")).authorized,
        true
      );

      // Sub-admin with manage_tags only: allowed manage_tags, denied gifts / subscriptions / owner-only actions
      assert.equal(
        (await supaClientMod.verifyAdminActionPermission(tagsOnlyToken, "update_vehicle")).authorized,
        true
      );
      assert.equal(
        (await supaClientMod.verifyAdminActionPermission(tagsOnlyToken, "issue_gifts")).authorized,
        false
      );
      assert.equal(
        (await supaClientMod.verifyAdminActionPermission(tagsOnlyToken, "convert_to_gift")).authorized,
        false
      );
      assert.equal(
        (await supaClientMod.verifyAdminActionPermission(tagsOnlyToken, "activate_subscription")).authorized,
        false
      );
      assert.equal(
        (await supaClientMod.verifyAdminActionPermission(tagsOnlyToken, "reset_owner_security")).authorized,
        false
      );
      assert.equal(
        (await supaClientMod.verifyAdminActionPermission(tagsOnlyToken, "reset_vendor_pin")).authorized,
        false
      );
      assert.equal(
        (await supaClientMod.verifyAdminActionPermission(tagsOnlyToken, "wipe_all_old_data")).authorized,
        false
      );

      // Sub-admin explicitly granted issue_gifts: allowed gift operations, denied ungranted operations
      assert.equal(
        (await supaClientMod.verifyAdminActionPermission(giftsToken, "issue_gifts")).authorized,
        true
      );
      assert.equal(
        (await supaClientMod.verifyAdminActionPermission(giftsToken, "convert_to_gift")).authorized,
        true
      );
      assert.equal(
        (await supaClientMod.verifyAdminActionPermission(giftsToken, "import_gift_stickers")).authorized,
        true
      );
      assert.equal(
        (await supaClientMod.verifyAdminActionPermission(giftsToken, "manage_tags")).authorized,
        false
      );
      assert.equal(
        (await supaClientMod.verifyAdminActionPermission(giftsToken, "danger_reset")).authorized,
        false
      );
    }
  );

  await runTest(
    "Gifts",
    "redeemGiftSticker rejects non-gift stickers and grants exactly 30 days on valid gift_ready sticker",
    async () => {
      const storePath = path.join(
        projectRoot,
        "src/data/local-lifecycle-store.json"
      );
      fs.mkdirSync(path.dirname(storePath), { recursive: true });
      fs.writeFileSync(
        storePath,
        JSON.stringify({
          stickers: {
            "LY-NORM-0001": {
              code: "LY-NORM-0001",
              status: "unactivated",
              packageType: "yearly",
              planType: "yearly",
              vendorId: null,
              orderId: null,
              customerPhone: null,
              customerName: null,
              activationSource: null,
              activatedAt: null,
              subscriptionStartsAt: null,
              subscriptionExpiresAt: null,
              updatedAt: new Date().toISOString(),
            },
            "LY-GIFT-0030": {
              code: "LY-GIFT-0030",
              status: "gift_ready",
              packageType: "gift",
              planType: "gift",
              vendorId: null,
              orderId: null,
              customerPhone: null,
              customerName: null,
              activationSource: "gift_promo",
              activatedAt: null,
              subscriptionStartsAt: null,
              subscriptionExpiresAt: null,
              updatedAt: new Date().toISOString(),
            },
          },
          orders: [],
          vendors: [],
          corporateLeads: [],
          salesLedger: [],
        }),
        "utf8"
      );

      const nonGiftAttempt = await lifecycleMod.redeemGiftSticker({
        code: "LY-NORM-0001",
        phone: "0912223344",
        ownerName: "زبون",
      });
      assert.equal(nonGiftAttempt.ok, false);

      const giftAttempt = await lifecycleMod.redeemGiftSticker({
        code: "LY-GIFT-0030",
        phone: "0912223344",
        ownerName: "صاحب الهدية",
      });
      assert.equal(giftAttempt.ok, true);
      assert.equal(giftAttempt.sticker?.planType, "gift");
      const startMs = new Date(giftAttempt.sticker.subscriptionStartsAt).getTime();
      const expMs = new Date(giftAttempt.sticker.subscriptionExpiresAt).getTime();
      assert.equal(Math.round((expMs - startMs) / (1000 * 60 * 60 * 24)), 30);
    }
  );

  // =========================================================================
  // 4. ثبات الملكية وعدم وجود نقل أو استرداد خاص للملكية
  // =========================================================================
  await runTest(
    "Ownership",
    "Ownership cannot be transferred via saveOwnerSecuritySetup, admin update_vehicle, dashboard, or recoveryKey (410)",
    async () => {
      const storePath = path.join(projectRoot, "src/data/local-tags-store.json");
      fs.mkdirSync(path.dirname(storePath), { recursive: true });
      fs.writeFileSync(
        storePath,
        JSON.stringify({
          "LY-OWNR-9999": {
            tag_code: "LY-OWNR-9999",
            status: "ACTIVE",
            owner_phone: "+218911234567",
            owner_name: "المالك الأصلي",
            owner_pin_hash: supaClientMod.hashAdminPinScrypt("123456"),
            vehicle_brand: "Toyota",
            vehicle_model: "Corolla",
            city: "طرابلس",
            alert_channel: "BOTH",
            plan_type: "yearly",
            package_type: "yearly",
          },
        }),
        "utf8"
      );

      // محاولة تغيير المالك عبر saveOwnerSecuritySetup
      const hijackRes = await supaClientMod.saveOwnerSecuritySetup({
        tagCode: "LY-OWNR-9999",
        ownerPhone: "0929998877",
        ownerPin: "654321",
        recoveryKey: "BK-1234-5678",
      });
      assert.equal(hijackRes.ok, false);

      // محاولة تغيير المالك عبر لوحة الإدارة update_vehicle
      const adminTransferRes = await supaClientMod.adminManageTagLifecycle({
        action: "update_vehicle",
        tagCode: "LY-OWNR-9999",
        adminName: "مالك المنصة",
        ownerPhone: "0929998877",
        vehicleInfo: "Toyota Corolla",
      });
      assert.equal(adminTransferRes.ok, false);

      // مسار BK-XXXX-XXXX الخاص باسترداد الملكية ملغى نهائياً (410 Gone)
      const resetReq = new Request("http://127.0.0.1:3000/api/auth/reset-pin", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          ownerPhone: "0911234567",
          recoveryKey: "BK-1234-5678",
          newPin: "654321",
        }),
      });
      const resetRes = await resetPinRoute.POST(resetReq);
      assert.equal(resetRes.status, 410);

      // لوحة الإدارة القديمة في /api/dashboard ترفض التعديل للمشرفين غير المالك (403) وترفض تغيير الملكية حتى للمالك (403)
      const subToken = supaClientMod.createAdminSessionToken({
        id: "sub-tags-only",
        phone: "0910000002",
        role: "OPERATIONS_ADMIN",
        fullName: "مشرف ملصقات",
      });
      const dashReq = new NextRequest("http://127.0.0.1:3000/api/dashboard", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${subToken}`,
        },
        body: JSON.stringify({
          action: "update_owner_profile",
          tagCode: "LY-OWNR-9999",
          ownerPhone: "0929998877",
        }),
      });
      const dashRes = await dashboardRoute.POST(dashReq);
      assert.equal(dashRes.status, 403);

      const ownerDashToken = supaClientMod.createAdminSessionToken({
        id: "owner-1",
        phone: "0910000001",
        role: "SUPER_ADMIN",
        fullName: "مالك المنصة",
      });
      const ownerTransferReq = new NextRequest(
        "http://127.0.0.1:3000/api/dashboard",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${ownerDashToken}`,
          },
          body: JSON.stringify({
            action: "update_owner_profile",
            tagCode: "LY-OWNR-9999",
            ownerPhone: "0929998877",
          }),
        }
      );
      const ownerTransferRes = await dashboardRoute.POST(ownerTransferReq);
      assert.equal(ownerTransferRes.status, 403);
    }
  );

  // =========================================================================
  // 5. الموردون (الهاتف إلزامي) والمخزون غير المخصص (مشروع في المخزن ولا يُباع عشوائياً)
  // =========================================================================
  await runTest(
    "Suppliers & Inventory",
    "Supplier phone is mandatory at creation; unassigned stock remains safely in storage and cannot be activated by vendors",
    async () => {
      const storePath = path.join(
        projectRoot,
        "src/data/local-lifecycle-store.json"
      );
      fs.writeFileSync(
        storePath,
        JSON.stringify({
          stickers: {
            "LY-STG-0001": {
              code: "LY-STG-0001",
              status: "unactivated",
              packageType: "yearly",
              planType: "yearly",
              vendorId: null,
              orderId: null,
              customerPhone: null,
              customerName: null,
              activationSource: null,
              activatedAt: null,
              subscriptionStartsAt: null,
              subscriptionExpiresAt: null,
              updatedAt: new Date().toISOString(),
            },
          },
          orders: [],
          vendors: [],
          corporateLeads: [],
          salesLedger: [],
        }),
        "utf8"
      );

      const missingPhone = await lifecycleMod.createVendor({
        name: "متجر بدون هاتف",
        phone: "",
        city: "طرابلس",
      });
      assert.equal(missingPhone.ok, false);

      const created = await lifecycleMod.createVendor({
        name: "نقطة بيع طرابلس",
        phone: "0915556677",
        city: "طرابلس",
        pin: "4455",
      });
      assert.equal(created.ok, true);
      assert.ok(created.vendor?.id);
      assert.equal(created.vendor.phone, "+218915556677");

      // تسجيل دخول التاجر برمز خاطئ أو فارغ مرفوض
      assert.equal(
        (await lifecycleMod.authenticateVendor("0915556677", "")).ok,
        false
      );
      assert.equal(
        (await lifecycleMod.authenticateVendor("0915556677", "4455")).ok,
        true
      );

      // إعادة تعيين PIN التاجر من المالك
      const resetPinRes = await lifecycleMod.resetVendorPin(
        created.vendor.id,
        "7788"
      );
      assert.equal(resetPinRes.ok, true);
      assert.equal(
        (await lifecycleMod.authenticateVendor("0915556677", "4455")).ok,
        false
      );
      assert.equal(
        (await lifecycleMod.authenticateVendor("0915556677", "7788")).ok,
        true
      );

      // المخزون غير المخصص (vendorId === null) لا يمكن للتاجر تفعيله قبل التخصيص، ويظل محفوظاً في المخزن
      const unassignedAttempt = await lifecycleMod.vendorActivateCashSticker({
        vendorId: created.vendor.id,
        code: "LY-STG-0001",
        planType: "monthly",
        customerPhone: "0913334455",
        customerName: "مشتري",
      });
      assert.equal(unassignedAttempt.ok, false);

      const afterUnassigned = await lifecycleMod.getStickerLifecycle("LY-STG-0001");
      assert.equal(afterUnassigned?.status, "unactivated");
      assert.equal(afterUnassigned?.vendorId ?? null, null);

      // بعد تخصيص المخزون لعهدة التاجر يمكنه تفعيل الاشتراك الشهري (10 د.ل / 30 يوماً)
      await lifecycleMod.assignStickersToVendor(created.vendor.id, [
        "LY-STG-0001",
      ]);
      const validSale = await lifecycleMod.vendorActivateCashSticker({
        vendorId: created.vendor.id,
        code: "LY-STG-0001",
        planType: "monthly",
        customerPhone: "0913334455",
        customerName: "مشتري",
      });
      assert.equal(validSale.ok, true);
      assert.equal(validSale.sticker?.planType, "monthly");
      const mStart = new Date(validSale.sticker.subscriptionStartsAt).getTime();
      const mExp = new Date(validSale.sticker.subscriptionExpiresAt).getTime();
      assert.equal(Math.round((mExp - mStart) / (1000 * 60 * 60 * 24)), 30);
    }
  );

  // =========================================================================
  // 6. PIN واحد عند الدخول فقط + إعادة تعيين PIN من المالك + إلغاء Scratch-PIN
  // =========================================================================
  await runTest(
    "Login PIN & Scratch-PIN",
    "Scratch-PIN verify-pin endpoint returns 410 Gone; single scrypt PIN verifies login and resets across all owner tags",
    async () => {
      const verifyReq = new Request(
        "http://127.0.0.1:3000/api/tags/LY-PIN-1001/verify-pin",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ scratchPin: "123456" }),
        }
      );
      const verifyRes = await verifyPinRoute.POST(verifyReq, {
        params: Promise.resolve({ tagCode: "LY-PIN-1001" }),
      });
      assert.equal(verifyRes.status, 410);
      const verifyBody = await verifyRes.json();
      assert.equal(verifyBody.cancelled, true);

      const storePath = path.join(projectRoot, "src/data/local-tags-store.json");
      fs.writeFileSync(
        storePath,
        JSON.stringify({
          "LY-PIN-1001": {
            tag_code: "LY-PIN-1001",
            status: "ACTIVE",
            owner_phone: "+218914445566",
            owner_name: "مالك سيارتين",
            owner_pin_hash: supaClientMod.hashAdminPinScrypt("112233"),
            vehicle_brand: "Kia",
            vehicle_model: "Rio",
            city: "بنغازي",
            alert_channel: "BOTH",
          },
          "LY-PIN-1002": {
            tag_code: "LY-PIN-1002",
            status: "ACTIVE",
            owner_phone: "+218914445566",
            owner_name: "مالك سيارتين",
            owner_pin_hash: supaClientMod.hashAdminPinScrypt("112233"),
            vehicle_brand: "Hyundai",
            vehicle_model: "Elantra",
            city: "بنغازي",
            alert_channel: "BOTH",
          },
        }),
        "utf8"
      );

      assert.equal(
        (await supaClientMod.verifyOwnerLogin({ ownerPhone: "+218914445566", pin: "" })).ok,
        false
      );
      assert.equal(
        (await supaClientMod.verifyOwnerLogin({ ownerPhone: "+218914445566", pin: "112233" })).ok,
        true
      );

      // المالك يعيد تعيين PIN الموحد للمستخدم — يتم تطبيقه على كل ملصقاته دون تغيير الملكية
      const ownerReset = await supaClientMod.adminManageTagLifecycle({
        action: "reset_owner_security",
        tagCode: "LY-PIN-1001",
        adminName: "مالك المنصة",
        newOwnerPin: "998877",
      });
      assert.equal(ownerReset.ok, true);

      assert.equal(
        (await supaClientMod.verifyOwnerLogin({ ownerPhone: "+218914445566", pin: "112233" })).ok,
        false
      );
      const loginUnified = await supaClientMod.verifyOwnerLogin({
        ownerPhone: "+218914445566",
        pin: "998877",
      });
      assert.equal(loginUnified.ok, true);
      const updatedStore = JSON.parse(fs.readFileSync(storePath, "utf8"));
      assert.equal(
        supaClientMod.verifyAdminPinHash(
          "998877",
          updatedStore["LY-PIN-1002"].owner_pin_hash
        ).valid,
        true
      );
    }
  );

  // =========================================================================
  // 7. إشعارات انتهاء الاشتراك (السنوي [30,15,5,0,-7] والشهري [7,0,-7])
  // =========================================================================
  await runTest(
    "WhatsApp Expiry Notifications",
    "Yearly [30, 15, 5, 0, -7] and Monthly [7, 0, -7] schedules are distinct, idempotent, re-check before send, and suppress on renewal",
    async () => {
      assert.deepEqual(
        [...expiryNotifMod.YEARLY_EXPIRY_SCHEDULE_DAYS],
        [30, 15, 5, 0, -7]
      );
      assert.deepEqual(
        [...expiryNotifMod.MONTHLY_EXPIRY_SCHEDULE_DAYS],
        [7, 0, -7]
      );

      const now = new Date("2026-06-01T10:00:00.000Z");

      // سنوي: يعمل في 30، 15، 5، 0، -7 ويتجاهل 7 أيام أو 14 يوماً
      for (const offset of [30, 15, 5, 0, -7]) {
        const exp = new Date(now.getTime() + offset * 86400000)
          .toISOString()
          .slice(0, 10);
        const ev = expiryNotifMod.evaluateSubscriptionExpiryCandidate(
          {
            tagCode: "LY-YR-01",
            ownerPhone: "+218910000010",
            status: "ACTIVE",
            planType: "yearly",
            subscriptionExpiresAt: exp,
          },
          now
        );
        assert.equal(ev.shouldSend, true, `yearly offset ${offset} should send`);
        assert.equal(ev.scheduleKind, "yearly");
      }
      const yrSkip7 = expiryNotifMod.evaluateSubscriptionExpiryCandidate(
        {
          tagCode: "LY-YR-01",
          ownerPhone: "+218910000010",
          status: "ACTIVE",
          planType: "yearly",
          subscriptionExpiresAt: "2026-06-08",
        },
        now
      );
      assert.equal(yrSkip7.shouldSend, false);
      assert.equal(yrSkip7.skipReason, "not_milestone_day");

      // شهري: يعمل في 7، 0، -7 ويتجاهل 30، 15، 5
      for (const offset of [7, 0, -7]) {
        const exp = new Date(now.getTime() + offset * 86400000)
          .toISOString()
          .slice(0, 10);
        const ev = expiryNotifMod.evaluateSubscriptionExpiryCandidate(
          {
            tagCode: "LY-MO-01",
            ownerPhone: "+218910000020",
            status: "ACTIVE",
            planType: "monthly",
            subscriptionExpiresAt: exp,
          },
          now
        );
        assert.equal(ev.shouldSend, true, `monthly offset ${offset} should send`);
        assert.equal(ev.scheduleKind, "monthly");
      }
      for (const skipOffset of [30, 15, 5]) {
        const exp = new Date(now.getTime() + skipOffset * 86400000)
          .toISOString()
          .slice(0, 10);
        const ev = expiryNotifMod.evaluateSubscriptionExpiryCandidate(
          {
            tagCode: "LY-MO-01",
            ownerPhone: "+218910000020",
            status: "ACTIVE",
            planType: "monthly",
            subscriptionExpiresAt: exp,
          },
          now
        );
        assert.equal(ev.shouldSend, false, `monthly should skip ${skipOffset}`);
      }

      // منع التكرار (dedup) وإعادة التحقق ومنع إشعار +7 بعد التجديد
      const sentCalls = [];
      const markedCalls = [];
      const runOut = await expiryNotifMod.processSubscriptionExpiryNotifications({
        now,
        candidates: [
          {
            tagCode: "LY-DUP-01",
            ownerPhone: "+218910000030",
            status: "ACTIVE",
            planType: "monthly",
            subscriptionExpiresAt: "2026-06-08",
            lastSubReminderStage: "monthly:2026-06-08:d7",
          },
          {
            tagCode: "LY-RNW-01",
            ownerPhone: "+218910000040",
            status: "LOCKED",
            planType: "monthly",
            // منتهٍ قبل 7 أيام في القائمة الأولية، لكن المشترك جدّد قبل الإرسال
            subscriptionExpiresAt: "2026-05-25",
          },
          {
            tagCode: "LY-OK-01",
            ownerPhone: "+218910000050",
            status: "ACTIVE",
            planType: "yearly",
            subscriptionExpiresAt: "2026-06-16",
          },
        ],
        recheckCandidate: async (tagCode) => {
          if (tagCode === "LY-RNW-01") {
            return {
              tagCode: "LY-RNW-01",
              ownerPhone: "+218910000040",
              status: "ACTIVE",
              planType: "yearly",
              subscriptionExpiresAt: "2027-06-01",
              lastSubReminderStage: null,
            };
          }
          if (tagCode === "LY-OK-01") {
            return {
              tagCode: "LY-OK-01",
              ownerPhone: "+218910000050",
              status: "ACTIVE",
              planType: "yearly",
              subscriptionExpiresAt: "2026-06-16",
            };
          }
          return null;
        },
        sendNotice: async (ev) => {
          sentCalls.push(ev.tagCode);
          return { whatsappOk: true, smsAttempted: false, smsOk: false };
        },
        markSent: async (tagCode, stageKey) => {
          markedCalls.push({ tagCode, stageKey });
          return { ok: true };
        },
      });

      assert.equal(runOut.suppressedCount, 1);
      assert.deepEqual(sentCalls, ["LY-OK-01"]);
      assert.deepEqual(markedCalls, [
        { tagCode: "LY-OK-01", stageKey: "yearly:2026-06-16:d15" },
      ]);

      // حرس بيئة المعاينة يمنع أي إرسال حقيقي عند VERCEL_ENV=preview
      process.env.VERCEL_ENV = "preview";
      const prevAllow = process.env.ALLOW_PREVIEW_NOTIFICATIONS;
      delete process.env.ALLOW_PREVIEW_NOTIFICATIONS;
      try {
        const previewGuard = notifGuardMod.checkTwilioOutboundAllowed();
        assert.equal(previewGuard.allowed, false);
      } finally {
        delete process.env.VERCEL_ENV;
        if (prevAllow !== undefined) {
          process.env.ALLOW_PREVIEW_NOTIFICATIONS = prevAllow;
        }
      }
    }
  );
} finally {
  globalThis.fetch = originalFetch;
  for (const [p, content] of storeSnapshots.entries()) {
    if (content === null) {
      if (fs.existsSync(p)) fs.unlinkSync(p);
    } else {
      fs.writeFileSync(p, content, "utf8");
    }
  }
}

const passed = results.filter((r) => r.status === "PASS").length;
const failed = results.filter((r) => r.status === "FAIL").length;
console.log(`\nSUMMARY: ${passed}/${results.length} passed, ${failed} failed.`);
if (failed > 0) {
  process.exit(1);
}
