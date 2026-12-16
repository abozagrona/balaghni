import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const projectRoot = process.cwd();
const wfPath = path.join(projectRoot, ".github/workflows/whatsapp-fallback-worker.yml");
const wfContent = fs.readFileSync(wfPath, "utf8");

// استخراج سكربت التحقق الفعلي من داخل ملف Workflow لضمان اختبار الكود نفسه
const match = wfContent.match(/node -e '([\s\S]*?)\n\s*'\n/);
assert.ok(match, "تعذر استخراج سكربت التحقق من WORKER_BASE_URL من ملف Workflow");
const validationScript = match[1];

function runWorkflowUrlValidator(workerBaseUrl) {
  const env = { ...process.env };
  delete env.WORKER_BASE_URL;
  if (workerBaseUrl !== undefined) {
    env.WORKER_BASE_URL = workerBaseUrl;
  }
  return spawnSync(process.execPath, ["-e", validationScript], {
    env,
    encoding: "utf8",
  });
}

const results = [];
function runTest(name, fn) {
  try {
    fn();
    results.push({ name, status: "PASS" });
    console.log(`✅ PASS: ${name}`);
  } catch (err) {
    results.push({ name, status: "FAIL", err });
    console.error(`❌ FAIL: ${name}`, err);
  }
}

runTest("1. رفض WORKER_BASE_URL الفارغ أو المفقود", () => {
  const rUnset = runWorkflowUrlValidator(undefined);
  assert.equal(rUnset.status, 1);
  const rEmpty = runWorkflowUrlValidator("   ");
  assert.equal(rEmpty.status, 1);
});

runTest("2. رفض العناوين غير الصالحة بنيوياً", () => {
  const r = runWorkflowUrlValidator("not-a-valid-url");
  assert.equal(r.status, 1);
  assert.equal(r.stderr.includes("not-a-valid-url"), false);
});

const APPROVED_HOST = "balaghni-git-preview-security-release-zagrona.vercel.app";

runTest("3. رفض بروتوكول HTTP غير الآمن (بما في ذلك localhost)", () => {
  for (const url of [
    `http://${APPROVED_HOST}`,
    "http://localhost:3000",
    "http://127.0.0.1:3000",
  ]) {
    const r = runWorkflowUrlValidator(url);
    assert.equal(r.status, 1, `يجب رفض ${url}`);
    assert.match(r.stderr, /HTTPS is required/);
    assert.equal(r.stderr.includes(url), false);
    assert.equal(r.stderr.includes(APPROVED_HOST), false);
  }
});

runTest("4. رفض المنافذ غير القياسية أو الصريحة على النطاق المعتمد", () => {
  for (const url of [
    `https://${APPROVED_HOST}:8443`,
    `https://${APPROVED_HOST}:443`,
  ]) {
    const r = runWorkflowUrlValidator(url);
    assert.equal(r.status, 1, `يجب رفض المنفذ في ${url}`);
    assert.match(r.stderr, /non-standard or explicit port is not allowed/);
    assert.equal(r.stderr.includes(APPROVED_HOST), false);
    assert.equal(r.stderr.includes("8443"), false);
    assert.equal(r.stderr.includes("443"), false);
  }
});

runTest("5. رفض نطاقات Production (www.balaghni.ly وbalaghni.ly وbalaghni.vercel.app)", () => {
  for (const url of [
    "https://www.balaghni.ly",
    "https://balaghni.ly",
    "https://balaghni.vercel.app",
    "https://balaghni-zagrona.vercel.app",
    "https://balaghni-git-main-zagrona.vercel.app",
  ]) {
    const r = runWorkflowUrlValidator(url);
    assert.equal(r.status, 1, `يجب رفض Production: ${url}`);
    assert.match(r.stderr, /host is not an approved Preview URL/);
    assert.equal(r.stderr.includes("balaghni.ly"), false);
    assert.equal(r.stderr.includes("balaghni.vercel.app"), false);
  }
});

runTest("6. رفض أي نطاق آخر أو نطاق مشابه مضلّل", () => {
  for (const url of [
    "https://evil.example.com",
    `https://${APPROVED_HOST}.evil.com`,
    `https://attacker-${APPROVED_HOST}`,
  ]) {
    const r = runWorkflowUrlValidator(url);
    assert.equal(r.status, 1, `يجب رفض النطاق غير المعتمد: ${url}`);
    assert.match(r.stderr, /host is not an approved Preview URL/);
    assert.equal(r.stderr.includes("evil.com"), false);
    assert.equal(r.stderr.includes(APPROVED_HOST), false);
  }
});

runTest("7. رفض العناوين التي تحتوي بيانات اعتماد أو مساراً أو استعلاماً أو Fragment على النطاق المعتمد", () => {
  for (const credUrl of [
    `https://user_secret:pass_secret@${APPROVED_HOST}`,
    `https://@${APPROVED_HOST}`,
  ]) {
    const rCred = runWorkflowUrlValidator(credUrl);
    assert.equal(rCred.status, 1, `يجب رفض بيانات الاعتماد في ${credUrl}`);
    assert.match(rCred.stderr, /credentials are not allowed/);
    assert.equal(rCred.stderr.includes("user_secret"), false);
    assert.equal(rCred.stderr.includes("pass_secret"), false);
    assert.equal(rCred.stderr.includes(APPROVED_HOST), false);
  }

  for (const [url, leakedToken] of [
    [`https://${APPROVED_HOST}/api/worker/whatsapp-fallback`, "whatsapp-fallback"],
    [`https://${APPROVED_HOST}/?cleanup=true`, "cleanup=true"],
    [`https://${APPROVED_HOST}/#secretfrag`, "secretfrag"],
  ]) {
    const r = runWorkflowUrlValidator(url);
    assert.equal(r.status, 1, `يجب رفض ${url}`);
    assert.match(r.stderr, /path, query, or hash is not allowed/);
    assert.equal(r.stderr.includes(leakedToken), false);
    assert.equal(r.stderr.includes(APPROVED_HOST), false);
  }
});

runTest("8. قبول عنوان فرع Preview المعتمد فقط (مع أو بدون / أخيرة)", () => {
  for (const url of [
    "https://balaghni-git-preview-security-release-zagrona.vercel.app",
    "https://balaghni-git-preview-security-release-zagrona.vercel.app/",
  ]) {
    const r = runWorkflowUrlValidator(url);
    assert.equal(r.status, 0, `يجب قبول ${url}: ${r.stderr}`);
  }
});

runTest("9. رفض balaghni-preview-zagrona.vercel.app صراحةً بعد إزالته من القائمة المعتمدة", () => {
  for (const url of [
    "https://balaghni-preview-zagrona.vercel.app",
    "https://balaghni-preview-zagrona.vercel.app/",
  ]) {
    const r = runWorkflowUrlValidator(url);
    assert.equal(r.status, 1, `يجب رفض ${url} بعد إزالته من APPROVED_PREVIEW_HOSTS`);
  }
});

runTest("10. التحقق من ترتيب خطوة الحماية قبل تشغيل Scheduler", () => {
  const validateIdx = wfContent.indexOf("- name: Validate approved Preview WORKER_BASE_URL");
  const triggerIdx = wfContent.indexOf("- name: Trigger WhatsApp fallback worker");
  assert.ok(validateIdx !== -1 && triggerIdx !== -1 && validateIdx < triggerIdx,
    "يجب أن تسبق خطوة التحقق خطوة تشغيل Scheduler"
  );
});

const failed = results.filter((r) => r.status === "FAIL");
console.log(`\n=== WORKFLOW WORKER_BASE_URL GUARD TESTS: ${results.length - failed.length}/${results.length} PASSED ===`);
if (failed.length > 0) {
  process.exit(1);
}
