# خطة تسويقية لمشروعك

موقع يكتب فيه الزائر تفاصيل مشروعه، ويطلع له خطة تسويقية كاملة بالذكاء الاصطناعي (Claude).
كل جهاز يحصل على **خطتين مجاناً**، وبعدها **٥ خطط بـ٥٠ ريال** بكود تفعيل.

## الملفات

| الملف | وش هو |
|---|---|
| `index.html` | صفحة الموقع |
| `admin.html` | لوحة المالك: تنشئين منها أكواد التفعيل |
| `config.js` | رابط الخادم |
| `logo.png` | الشعار |
| `worker/` | الخادم (Cloudflare Worker): يتصل بـClaude ويحسب الخطط |

## طريقة التشغيل

### ١. مفتاح Claude API
1. ادخلي على https://console.anthropic.com وسوي حساب.
2. اشحني رصيد من **Billing**.
3. من **API Keys** أنشئي مفتاح وانسخيه.

### ٢. الخادم على Cloudflare (مجاني للاستخدام البسيط)
تحتاجين Node.js على جهازك. بعدها في مجلد `worker`:

```bash
npm install -g wrangler
wrangler login
wrangler kv namespace create MP
```

انسخي الـ`id` اللي يطلع لك وحطيه في `worker/wrangler.toml` مكان `PUT_YOUR_KV_ID_HERE`. بعدها:

```bash
wrangler secret put ANTHROPIC_API_KEY   # الصقي مفتاح Claude
wrangler secret put ADMIN_KEY           # اختاري كلمة سر طويلة للوحة المالك
wrangler deploy
```

بيطلع لك رابط مثل `https://marketing-plan-api.xxxx.workers.dev`.

### ٣. اربطي الموقع بالخادم
افتحي `config.js` وحطي الرابط مكان `workerUrl`.

### ٤. فعّلي GitHub Pages
من المستودع: **Settings ← Pages ← Branch: main / root ← Save**.
بعد دقيقة يصير موقعك على `https://layan1700-blip.github.io/marketing/`.

### ٥. (اختياري) قفّلي الخادم على موقعك بس
في `worker/wrangler.toml` غيّري `ALLOWED_ORIGIN` من `*` إلى `https://layan1700-blip.github.io` ثم `wrangler deploy` مرة ثانية.

## طريقة البيع
1. العميل يضغط "اطلب عبر واتساب" ويحوّل لك.
2. تفتحين `admin.html` (مثل `.../marketing/admin.html`) وتدخلين بـ`ADMIN_KEY`.
3. تنشئين كود فيه ٥ خطط وترسلينه للعميل.
4. العميل يكتب الكود في الموقع ويكمّل.

## التكلفة
كل خطة تنولّد تنخصم من رصيدك في Claude API، فخلي سعر الباقة يغطيها. الخادم ما يسمح بأكثر من ٥ طلبات بالدقيقة من نفس الشبكة.

## ملاحظات
- الخطتين المجانية تنحسب حسب المتصفح في الجوال. إذا مسح الشخص بيانات المتصفح يرجع له العد.
- مفتاح Claude ما يظهر للزوار أبداً، هو محفوظ كسر في Cloudflare.
- عشان تغيرين السعر أو عدد الخطط المجانية: السعر في `index.html` (ابحثي عن `PKG`)، والعدد المجاني في `worker/src/index.js` (`FREE`) وفي نص الصفحة.
