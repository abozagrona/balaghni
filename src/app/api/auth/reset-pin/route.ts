import { NextRequest, NextResponse } from "next/server";
import { resetOwnerPinByOtp } from "@/lib/supabase/client";
import { verifyOtpCode } from "@/lib/otp-service";
import { formatFullLibyaE164 } from "@/lib/utils";
import {
  verifyAndConsumeOtpProof,
  createOwnerSessionToken,
  attachOwnerSessionCookie,
} from "@/lib/security-tokens";

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}));
    const rawPhone = String(body.ownerPhone || body.phone || "").trim();
    const recoveryKey = String(body.recoveryKey || "").trim().toUpperCase();
    const otpCode = String(body.otpCode || body.otp || "").trim();
    const newPin = String(body.newPin || "").trim();

    const fullPhone = formatFullLibyaE164(rawPhone);
    if (!fullPhone) {
      return NextResponse.json(
        {
          ok: false,
          error: "يرجى إدخال رقم الهاتف الليبي المسجل بشكل صحيح.",
        },
        { status: 400 }
      );
    }

    if (!/^\d{6}$/.test(newPin)) {
      return NextResponse.json(
        {
          ok: false,
          error: "يرجى اختيار رمز مرور جديد مكون من 6 أرقام.",
        },
        { status: 400 }
      );
    }

    // 1. المسار الأول: إعادة التعيين عبر رمز التحقق OTP (يرفض الثقة براية المتصفح وحدها دون شهادة تحقق الخادم)
    if (otpCode || body.otpVerified || body.otpProofToken) {
      if (otpCode) {
        const otpVerify = await verifyOtpCode(rawPhone, otpCode);
        if (!otpVerify.ok) {
          return NextResponse.json(
            {
              ok: false,
              error: otpVerify.error || "رمز التحقق OTP غير صحيح أو انتهت صلاحيته.",
            },
            { status: 400 }
          );
        }
      } else {
        const proofCheck = await verifyAndConsumeOtpProof(
          request,
          body.otpProofToken,
          fullPhone
        );
        if (!proofCheck.valid) {
          return NextResponse.json(
            {
              ok: false,
              error:
                proofCheck.error ||
                "يرجى إتمام التحقق من رقم الهاتف عبر رمز التحقق أولاً.",
            },
            { status: 401 }
          );
        }
      }

      const result = await resetOwnerPinByOtp({
        ownerPhone: fullPhone,
        newPin,
      });

      if (!result.ok || !result.record) {
        return NextResponse.json(
          {
            ok: false,
            error: result.error || "لم يتم العثور على سيارة مسجلة بهذا الرقم.",
          },
          { status: 404 }
        );
      }

      const ownerToken = createOwnerSessionToken({
        tagCode: result.record.tagCode,
        ownerPhone: result.record.ownerPhone || fullPhone,
      });
      const response = NextResponse.json({
        ok: true,
        message: "تم تحديث رمز المرور بنجاح عبر رمز التحقق!",
        tag: result.record,
      });
      attachOwnerSessionCookie(response, ownerToken, result.record.tagCode);
      return response;
    }

    // 2. مسار الاسترداد الخاص بالملكية (BK-XXXX-XXXX) ملغى — الملكية لا تتغير وإعادة تعيين PIN المنسي تتم عبر مالك المنصة
    if (recoveryKey) {
      return NextResponse.json(
        {
          ok: false,
          cancelled: true,
          error:
            "لا يوجد مسار استرداد خاص للملكية؛ في حال نسيان رمز الدخول (PIN) يرجى التواصل مع مالك المنصة لإعادة تعيينه.",
        },
        { status: 410 }
      );
    }

    return NextResponse.json(
      {
        ok: false,
        error:
          "في حال نسيان رمز الدخول (PIN) يرجى التواصل مع مالك المنصة لإعادة تعيينه أو استخدام التحقق عبر OTP.",
      },
      { status: 400 }
    );
  } catch {
    return NextResponse.json(
      {
        ok: false,
        error: "حدث خطأ أثناء إعادة تعيين رمز الدخول في قاعدة البيانات.",
      },
      { status: 500 }
    );
  }
}


