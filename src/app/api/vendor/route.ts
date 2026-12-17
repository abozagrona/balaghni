import { NextRequest, NextResponse } from "next/server";
import {
  authenticateVendor,
  getVendorInventory,
  listVendors,
  vendorActivateCashSticker,
} from "@/lib/lifecycle-service";
import { formatFullLibyaE164 } from "@/lib/utils";
import {
  createVendorSessionToken,
  verifyVendorSessionFromRequest,
  attachVendorSessionCookie,
  clearVendorSessionCookie,
} from "@/lib/security-tokens";
import {
  checkPinRateLimitAsync,
  recordPinFailureAsync,
  clearPinFailuresAsync,
  consumeDistributedRateLimit,
  getClientIp,
} from "@/lib/rate-limiter";

export async function GET(req: NextRequest) {
  const sessionCheck = verifyVendorSessionFromRequest(req);
  if (!sessionCheck.valid || !sessionCheck.payload) {
    const res = NextResponse.json(
      { ok: false, authenticated: false },
      { status: 401 }
    );
    if (sessionCheck.expired) {
      clearVendorSessionCookie(res);
    }
    return res;
  }

  const vendorId = sessionCheck.payload.vendorId;
  const vendors = await listVendors();
  const vendor = vendors.find((v) => v.id === vendorId && v.isActive);
  if (!vendor) {
    const res = NextResponse.json(
      { ok: false, authenticated: false },
      { status: 401 }
    );
    clearVendorSessionCookie(res);
    return res;
  }

  const inventory = await getVendorInventory(vendor.id);
  return NextResponse.json({
    ok: true,
    authenticated: true,
    vendor: {
      id: vendor.id,
      name: vendor.name,
      phone: vendor.phone,
      city: vendor.city,
    },
    inventory,
  });
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const action = String(body.action || "");

    if (action === "logout") {
      const res = NextResponse.json({ ok: true });
      clearVendorSessionCookie(res);
      return res;
    }

    if (action === "login") {
      const phone = String(body.phone || "").trim();
      const pin = String(body.pin || "").trim();

      const ip = getClientIp(req);
      const rateKey = `vendor_pin:${phone.replace(/[^\d]/g, "").slice(-9)}:${ip}`;
      const rateLimit = await checkPinRateLimitAsync(rateKey);
      if (!rateLimit.allowed) {
        return NextResponse.json(
          {
            ok: false,
            error: rateLimit.reason,
            retryAfterSeconds: rateLimit.retryAfterSeconds,
          },
          { status: 429 }
        );
      }

      const auth = await authenticateVendor(phone, pin);
      if (!auth.ok || !auth.vendor) {
        await recordPinFailureAsync(rateKey);
        return NextResponse.json(
          { ok: false, error: auth.error || "تعذر تسجيل الدخول." },
          { status: 401 }
        );
      }

      await clearPinFailuresAsync(rateKey);
      const inventory = await getVendorInventory(auth.vendor.id);
      const vendorToken = createVendorSessionToken({
        vendorId: auth.vendor.id,
        vendorPhone: auth.vendor.phone,
      });
      const res = NextResponse.json({
        ok: true,
        vendor: {
          id: auth.vendor.id,
          name: auth.vendor.name,
          phone: auth.vendor.phone,
          city: auth.vendor.city,
        },
        inventory,
      });
      attachVendorSessionCookie(res, vendorToken);
      return res;
    }

    if (action === "activate_cash") {
      const sessionCheck = verifyVendorSessionFromRequest(req);
      if (!sessionCheck.valid || !sessionCheck.payload) {
        return NextResponse.json(
          { ok: false, error: "يرجى تسجيل الدخول كـ تاجر أولاً." },
          { status: 401 }
        );
      }

      const vendorId = sessionCheck.payload.vendorId;
      const vendors = await listVendors();
      const vendor = vendors.find((v) => v.id === vendorId && v.isActive);
      if (!vendor) {
        return NextResponse.json(
          { ok: false, error: "حساب التاجر غير نشط أو غير موجود." },
          { status: 401 }
        );
      }

      const ip = getClientIp(req);
      const vendorLimit = await consumeDistributedRateLimit(
        "vendor:activate",
        `${vendorId}:${ip}`,
        30,
        10 * 60 * 1000,
        "fail_closed"
      );
      if (!vendorLimit.allowed) {
        return NextResponse.json(
          {
            ok: false,
            error:
              vendorLimit.source === "fail_closed"
                ? vendorLimit.reason || "خدمة التحقق الأمني غير متاحة مؤقتاً."
                : "تم تجاوز الحد المسموح لتفعيلات التاجر. يرجى الانتظار.",
            retryAfterSeconds: vendorLimit.retryAfterSeconds,
          },
          { status: vendorLimit.source === "fail_closed" ? 503 : 429 }
        );
      }

      const rawCustomerPhone = String(body.customerPhone || "").trim();
      const customerPhone = rawCustomerPhone
        ? formatFullLibyaE164(rawCustomerPhone)
        : "";
      if (rawCustomerPhone && !customerPhone) {
        return NextResponse.json(
          { ok: false, error: "يرجى إدخال رقم هاتف ليبي صحيح للزبون." },
          { status: 400 }
        );
      }

      const code = String(body.code || "").trim();
      const customerName = String(body.customerName || "").trim() || "عميل كاش";
      const requestedPlan =
        String(body.planType || body.packageType || "").trim().toLowerCase() ===
        "monthly"
          ? "monthly"
          : "yearly";
      const packageType = requestedPlan;

      const activation = await vendorActivateCashSticker({
        vendorId,
        code,
        packageType,
        planType: requestedPlan,
        customerPhone: customerPhone || undefined,
        customerName,
      });

      if (!activation.ok) {
        return NextResponse.json(
          { ok: false, error: activation.error },
          { status: 400 }
        );
      }

      const inventory = await getVendorInventory(vendorId);
      return NextResponse.json({
        ok: true,
        sticker: activation.sticker,
        inventory,
      });
    }

    return NextResponse.json({ ok: false, error: "إجراء غير مدعوم." }, { status: 400 });
  } catch {
    return NextResponse.json(
      { ok: false, error: "حدث خطأ غير متوقع." },
      { status: 500 }
    );
  }
}

