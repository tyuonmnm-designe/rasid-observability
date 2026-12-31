# راصد | RASID Observability

منصة تجريبية لمراقبة صحة الخدمات وقياساتها عبر API ولوحة عربية مبسطة. يمكن تشغيلها مباشرة داخل GitHub Codespaces دون Render.

## تشغيل الديمو عبر GitHub Codespaces

1. افتح المستودع: https://github.com/tyuonmnm-designe/rasid-observability
2. اضغط **Code** ثم **Codespaces** ثم **Create codespace on main**.
3. انتظر تجهيز بيئة التطوير (Node.js 20 أو أحدث).
4. افتح Terminal داخل Codespace ونفّذ الأوامر التالية، مع استبدال القيم بقيم سرية من اختيارك:

```bash
npm install
export NODE_ENV=production
export DASHBOARD_USER='rasid_operator'
export DASHBOARD_PASSWORD='ضع_كلمة_مرور_عشوائية_قوية_هنا'
export PROJECT_TOKENS='{"demo-app":"ضع_رمزاً_عشوائياً_طويلاً_هنا"}'
npm start
```

5. افتح تبويب **Ports** أسفل واجهة Codespaces. سيظهر المنفذ **4100** بعد بدء الخادم.
6. اضغط رابط **Forwarded Address** لفتح لوحة راصد. سيطلب المتصفح اسم المستخدم وكلمة المرور اللذين حددتهما في متغيرات البيئة.
7. اترك Codespace والخادم قيد التشغيل أثناء العرض. عند إيقاف البيئة يتوقف الديمو، وقد يتغير رابط المنفذ عند إنشاء بيئة جديدة.

**الخصوصية:** اترك المنفذ على **Private**. لا تغيّره إلى Public إلا إذا كنت تقصد مشاركة الديمو، وتأكد من استخدام كلمة مرور قوية وعدم وضع الأسرار في ملفات المستودع أو مشاركتها في المحادثات.

## فحص الصحة

افتح المسار التالي على نفس عنوان المنفذ:

```
/api/health
```

المتوقع: JSON يحتوي `"status":"ok"`.

## API

- `GET /api/health` فحص الصحة.
- `POST /api/ingest` استقبال قياس أو دفعة قياسات مع `Authorization: Bearer <project-token>`.
- `GET /api/summary` و`GET /api/events` محميتان بمصادقة Basic الخاصة بلوحة التحكم، وكذلك صفحة لوحة التحكم.

مثال payload:

```json
{"projectId":"demo-app","service":"api","type":"counter","name":"http.requests","value":1,"unit":"count","environment":"demo"}
```

## الاختبارات

```bash
npm test
node --check src/app.mjs
```

## حدود النسخة التجريبية

هذه نسخة إثبات مفهوم: التخزين في الذاكرة، لذلك تُفقد البيانات عند إعادة تشغيل الخدمة. لا توجد قاعدة بيانات دائمة أو عزل مؤسسات كامل أو تنبيهات تشغيلية. لا ترسل بيانات شخصية أو أسراراً أو محتوى طلبات المستخدمين. لا تعتبرها جاهزة للإنتاج.
