import { NextRequest, NextResponse } from "next/server";
import {
  pullAndActivateLockedTag,
  pullAndReserveCodTag,
  recordMarketplaceOrder,
} from "@/lib/lifecycle-service";
import {
  sendWhatsappAlertMessage,
  TWILIO_CONTENT_SIDS,
} from "@/lib/otp-service";
import {
  getAdminWhatsappNumber,
  getPackageConfig,
  normalizePackageType,
} from "@/lib/packages";
import {
  normalizePaymentMethod,
  verifyExternalPaymentConfirmation,
} from "@/lib/payments";
import {
  getSubscriptionPriceLyd,
  normalizeSubscriptionPlan,
  SUBSCRIPTION_PLANS,
} from "@/lib/subscription-rules";
import { formatFullLibyaE164 } from "@/lib/utils";
import { verifyAndConsumeOtpProof } from "@/lib/security-tokens";
import {
  checkOrderRateLimitAsync,
  recordOrderAttemptAsync,
  getClientIp,
} from "@/lib/rate-limiter";

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();

    const rawPlanInput = body.planType || body.packageType || body.tier;
    const subscriptionPlan = normalizeSubscriptionPlan(rawPlanInput);
    const planDef = SUBSCRIPTION_PLANS[subscriptionPlan];
    const pkgType = subscriptionPlan === "monthly" ? "monthly" : "yearly";
    const pkgConfig = getPackageConfig(pkgType);
    const paymentMethod = normalizePaymentMethod(body.paymentMethod);

    const fullName = String(body.customerName || body.fullName || "").trim();
    const rawPhone = String(body.customerPhone || body.phone || "").trim();
    const phone = formatFullLibyaE164(rawPhone);
    const city = String(body.city || "طرابلس").trim();
    const address = String(body.address || "").trim();
    const quantity = Math.min(5, Math.max(1, Number(body.quantity || 1)));
    const unitPriceLyd = getSubscriptionPriceLyd(subscriptionPlan);
    const totalLyd = unitPriceLyd * quantity;

    if (!fullName || !phone || !address) {
      return NextResponse.json(
        { ok: false, error: "يرجى تعبئة الاسم الكامل ورقم الهاتف الليبي الصحيح والعنوان." },
        { status: 400 }
      );
    }

    // 1. فحص حدود المعدل المركزي (Distributed Rate Limit) لمنع استنزاف مخزون الملصقات
    const ip = getClientIp(req);
    const rateLimit = await checkOrderRateLimitAsync(phone, ip);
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

    // 2. التحقق الإلزامي من ملكية رقم الهاتف عبر رمز التحقق (OTP Proof Token) الموقّع من الخادم
    const otpProofCheck = await verifyAndConsumeOtpProof(
      req,
      body.otpProofToken,
      phone
    );
    if (!otpProofCheck.valid) {
      return NextResponse.json(
        {
          ok: false,
          requiresOtp: true,
          error:
            otpProofCheck.error ||
            "يرجى تأكيد رقم هاتفك عبر رمز التحقق قبل إتمام الطلب وسحب الملصق.",
        },
        { status: 401 }
      );
    }

    await recordOrderAttemptAsync(phone, ip);

    const adminPhone = getAdminWhatsappNumber();
    const orderId = `ORD-${Date.now().toString(36).toUpperCase()}`;

    // وسائل الدفع غير النقدية تتطلب تأكيداً فعلياً من مزود الدفع المعتمد (لا يتم تزييف نجاح الدفع أبداً)
    if (paymentMethod !== "cash") {
      const paymentVerification = await verifyExternalPaymentConfirmation({
        methodId: paymentMethod,
        paymentReference: body.paymentReference ? String(body.paymentReference) : null,
        expectedAmountLyd: totalLyd,
      });
      if (!paymentVerification.confirmed) {
        return NextResponse.json(
          {
            ok: false,
            paymentProviderPending:
              paymentVerification.code === "PAYMENT_PROVIDER_PENDING",
            paymentMethod,
            error:
              paymentVerification.error ||
              "وسيلة الدفع المختارة قيد الربط مع شركة الدفع المعتمدة ولم تؤكد بعد.",
          },
          {
            status:
              paymentVerification.code === "PAYMENT_PROVIDER_PENDING" ? 501 : 402,
          }
        );
      }

      const startsAt = new Date().toISOString();
      const exp = new Date(startsAt);
      exp.setUTCDate(exp.getUTCDate() + planDef.durationDays);
      const expiresAt = exp.toISOString();

      const activatedCodes: string[] = [];
      let lastActivateError = "";
      for (let i = 0; i < quantity; i++) {
        const pullRes = await pullAndActivateLockedTag({
          planType: subscriptionPlan,
          packageType: pkgType,
          buyerName: fullName,
          buyerPhone: phone,
          deliveryCity: city,
          deliveryAddress: address,
          orderId,
          excludeCodes: activatedCodes,
          paymentMethod: "online",
          startsAt,
          expiresAt,
        });
        if (!pullRes.ok || !pullRes.stickerCode) {
          lastActivateError = pullRes.error || "";
          break;
        }
        activatedCodes.push(pullRes.stickerCode);
      }

      if (activatedCodes.length === 0) {
        return NextResponse.json(
          {
            ok: false,
            error:
              lastActivateError ||
              "لا توجد ملصقات متاحة (LOCKED) في المخزن حالياً. يرجى استيراد دفعة جديدة من لوحة الأدمن.",
          },
          { status: 409 }
        );
      }

      const primaryAssignedCode = activatedCodes[0];
      const joinedAssignedCodes = activatedCodes.join(", ");
      const actualTotalLyd = unitPriceLyd * activatedCodes.length;

      const onlineOrderRes = await recordMarketplaceOrder({
        orderCode: primaryAssignedCode,
        packageType: pkgType,
        quantity: activatedCodes.length,
        customerName: fullName,
        customerPhone: phone,
        city,
        address,
        vehicleModel: null,
        totalLyd: actualTotalLyd,
        paymentMethod,
        paymentStatus: "paid",
        assignedTagCode: joinedAssignedCodes,
        status: "completed",
        subscriptionStartsAt: startsAt,
        subscriptionExpiresAt: expiresAt,
      });

      if (!onlineOrderRes.supabaseSaved) {
        return NextResponse.json(
          {
            ok: false,
            error:
              (onlineOrderRes as { error?: string }).error ||
              "تعذر حفظ الطلب في قاعدة البيانات، يرجى المحاولة مرة أخرى.",
          },
          { status: 500 }
        );
      }

      return NextResponse.json({
        ok: true,
        stickerCode: primaryAssignedCode,
        stickerCodes: activatedCodes,
        planType: subscriptionPlan,
        packageType: pkgType,
        packageName: planDef.nameAr,
        durationDays: planDef.durationDays,
        totalLyd: actualTotalLyd,
        paymentMethod,
        paymentStatus: "paid",
        status: "completed",
        subscriptionStartsAt: startsAt,
        subscriptionExpiresAt: expiresAt,
      });
    }

    // مسار الدفع نقداً (كاش عند الاستلام): حجز الملصق بانتظار التوصيل وتأكيد استلام الكاش
    const reservedCodes: string[] = [];
    let lastReserveError = "";
    for (let i = 0; i < quantity; i++) {
      const reserveRes = await pullAndReserveCodTag({
        planType: subscriptionPlan,
        packageType: pkgType,
        buyerName: fullName,
        buyerPhone: phone,
        deliveryCity: city,
        deliveryAddress: address,
        orderId,
        excludeCodes: reservedCodes,
      });
      if (!reserveRes.ok || !reserveRes.stickerCode) {
        lastReserveError = reserveRes.error || "";
        break;
      }
      reservedCodes.push(reserveRes.stickerCode);
    }

    if (reservedCodes.length === 0) {
      return NextResponse.json(
        {
          ok: false,
          error:
            lastReserveError ||
            "لا توجد ملصقات متاحة (LOCKED) في المخزن حالياً. يرجى استيراد دفعة جديدة من لوحة الأدمن.",
        },
        { status: 409 }
      );
    }

    const primaryCode = reservedCodes[0];
    const joinedCodes = reservedCodes.join(", ");
    const actualCashTotalLyd = unitPriceLyd * reservedCodes.length;

    const codOrderRes = await recordMarketplaceOrder({
      orderCode: primaryCode,
      packageType: pkgType,
      quantity: reservedCodes.length,
      customerName: fullName,
      customerPhone: phone,
      city,
      address,
      vehicleModel: null,
      totalLyd: actualCashTotalLyd,
      paymentMethod: "cod",
      paymentStatus: "pending_cod",
      assignedTagCode: joinedCodes,
      status: "pending_delivery",
      subscriptionStartsAt: null,
      subscriptionExpiresAt: null,
    });

    if (!codOrderRes.supabaseSaved) {
      return NextResponse.json(
        {
          ok: false,
          error:
            (codOrderRes as { error?: string }).error ||
            "تعذر حفظ طلب الدفع عند الاستلام في قاعدة البيانات، يرجى المحاولة مرة أخرى.",
        },
        { status: 500 }
      );
    }

    await sendWhatsappAlertMessage(
      adminPhone,
      `تنبيه إداري - منصة بلّغني:\nتم استلام طلب جديد (دفع كاش عند الاستلام)\nالأكواد: ${joinedCodes}\nالباقة: ${planDef.nameAr}\nالمستلم: ${fullName} (${phone})\nالمدينة والعنوان: ${city} - ${address}\nالإجمالي: ${actualCashTotalLyd} د.ل — يرجى المتابعة من لوحة الإدارة`,
      null,
      {
        twilioContentSid: TWILIO_CONTENT_SIDS.ADMIN_ALERT,
        twilioContentVariables: {
          "1": "دفع كاش عند الاستلام",
          "2": joinedCodes,
          "3": planDef.nameAr,
          "4": fullName,
          "5": phone,
          "6": `${city} - ${address}`,
          "7": String(actualCashTotalLyd),
        },
      }
    );

    await sendWhatsappAlertMessage(
      phone,
      `مرحبا ${fullName}، تم استلام طلبك لملصق بلّغني بنجاح\nكود الملصق المحجوز: ${joinedCodes}\nالباقة: ${planDef.nameAr}\nطريقة الدفع: كاش عند الاستلام (${actualCashTotalLyd} د.ل)\nحالة الطلب: بانتظار التوصيل والدفع\nسيتم التواصل معك قريباً لتنسيق التوصيل، وبعد الاستلام يمكنك ربط الملصق بسيارتك`,
      null,
      {
        twilioContentSid: TWILIO_CONTENT_SIDS.ORDER_COD,
        twilioContentVariables: {
          "1": fullName,
          "2": joinedCodes,
          "3": planDef.nameAr,
          "4": String(actualCashTotalLyd),
        },
      }
    );

    return NextResponse.json({
      ok: true,
      stickerCode: primaryCode,
      stickerCodes: reservedCodes,
      planType: subscriptionPlan,
      packageType: pkgType,
      packageName: planDef.nameAr || pkgConfig.name,
      durationDays: planDef.durationDays,
      totalLyd: actualCashTotalLyd,
      paymentMethod: "cash",
      paymentStatus: "pending_cod",
      status: "pending_delivery",
      subscriptionStartsAt: null,
      subscriptionExpiresAt: null,
    });
  } catch {
    return NextResponse.json(
      { ok: false, error: "تعذر تسجيل الطلب حالياً." },
      { status: 500 }
    );
  }
}

