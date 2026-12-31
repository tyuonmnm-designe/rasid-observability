# راصد | RASID Observability

منصة تجريبية لمراقبة صحة الخدمات وقياساتها عبر API ولوحة عربية مبسطة.

## تشغيل محلي
1. استخدم Node.js 20 أو أحدث.
2. انسخ `.env.example` إلى `.env` واضبط القيم السرية.
3. شغّل `npm test` ثم `npm start`.
4. افتح `http://localhost:4100`.

## نشر نسخة تجريبية على Render
المستودع يتضمن `render.yaml`. استخدم زر النشر:
https://render.com/deploy?repo=https://github.com/tyuonmnm-designe/rasid-observability

عند إعداد متغيرات الخدمة في Render:
- `DASHBOARD_USER`: اسم مستخدم قوي.
- `DASHBOARD_PASSWORD`: كلمة مرور عشوائية لا تقل عن 24 حرفاً.
- `PROJECT_TOKENS`: JSON يربط معرف كل مشروع برمز عشوائي مستقل لا يقل عن 32 حرفاً، مثال توضيحي فقط: `{"demo-app":"REPLACE_WITH_RANDOM_TOKEN_32_CHARS_MIN"}`.

بعد النشر، افتح رابط Render الذي ينشئه لك، ثم أضف `/api/health` لفحص الخدمة.

## API
- `GET /api/health` فحص الصحة.
- `POST /api/ingest` استقبال قياس أو دفعة قياسات مع `Authorization: Bearer <project-token>`.
- `GET /api/summary` و`GET /api/events` محميتان بمصادقة Basic الخاصة بلوحة التحكم.

مثال payload:
```json
{"projectId":"demo-app","service":"api","type":"counter","name":"http.requests","value":1,"unit":"count","environment":"production"}
```

## حدود النسخة التجريبية
هذه نسخة إثبات مفهوم: التخزين في الذاكرة، لذلك البيانات تُفقد عند إعادة تشغيل الخدمة، ولا توجد قاعدة بيانات أو عزل مؤسسات كامل أو تنبيهات تشغيلية. لا ترسل بيانات شخصية أو أسراراً أو محتوى طلبات المستخدمين. لا تعتبرها جاهزة للإنتاج.
