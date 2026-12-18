// خادم "خطة تسويقية لمشروعك" على Cloudflare Workers
// - يولّد الخطة من Claude API (المفتاح محفوظ هنا كسر، ما يظهر للزوار)
// - يحسب الخطتين المجانية لكل جهاز، ويتحقق من أكواد التفعيل المدفوعة
// المتطلبات: KV باسم MP، وأسرار ANTHROPIC_API_KEY و ADMIN_KEY

const FREE = 2;
const MODEL = 'claude-sonnet-5-5';

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const origin = env.ALLOWED_ORIGIN || '*';
    const cors = {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
      'Access-Control-Allow-Headers': 'content-type,authorization',
      'Vary': 'Origin',
    };
    const json = (d, status = 200) => new Response(JSON.stringify(d), { status, headers: { ...cors, 'content-type': 'application/json; charset=utf-8' } });
    if (req.method === 'OPTIONS') return new Response(null, { headers: cors });

    try {
      if (url.pathname === '/quota' && req.method === 'GET') {
        const dev = clean(url.searchParams.get('device'), 64);
        const code = cleanCode(url.searchParams.get('code'));
        return json(await quota(env, dev, code));
      }

      if (url.pathname === '/plan' && req.method === 'POST') {
        const ip = req.headers.get('cf-connecting-ip') || 'x';
        if (!(await rateOk(env, ip))) return json({ error: 'rate_limited' }, 429);
        const body = await req.json().catch(() => null);
        if (!body || !body.project) return json({ error: 'bad_request' }, 400);
        const dev = clean(body.device, 64);
        const code = cleanCode(body.code);
        if (!dev) return json({ error: 'bad_request' }, 400);
        const o = sanitize(body.project);
        if (!o.name || !o.type || !o.desc) return json({ error: 'missing_fields' }, 400);

        const q = await quota(env, dev, code);
        let use;
        if (q.free > 0) use = 'free';
        else if (q.paid > 0) use = 'paid';
        else return json({ error: 'payment_required' }, 402);

        const up = await fetch('https://api.anthropic.com/v1/messages', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-api-key': env.ANTHROPIC_API_KEY,
            'anthropic-version': '2023-06-01',
          },
          body: JSON.stringify({ model: env.MODEL || MODEL, max_tokens: 8000, stream: true, messages: [{ role: 'user', content: prompt(o) }] }),
        });
        if (!up.ok || !up.body) return json({ error: 'upstream', status: up.status }, 502);

        // count the plan only once Claude has accepted the request
        if (use === 'free') await env.MP.put('dev:' + dev, String(FREE - q.free + 1));
        else await env.MP.put('code:' + code, String(q.paid - 1));

        // turn Claude's event stream into plain text for the page
        const { readable, writable } = new TransformStream();
        (async () => {
          const w = writable.getWriter(), enc = new TextEncoder(), dec = new TextDecoder();
          const rd = up.body.getReader(); let buf = '';
          try {
            for (;;) {
              const { done, value } = await rd.read(); if (done) break;
              buf += dec.decode(value, { stream: true });
              let k;
              while ((k = buf.indexOf('\n')) >= 0) {
                const line = buf.slice(0, k).trim(); buf = buf.slice(k + 1);
                if (!line.startsWith('data:')) continue;
                try {
                  const ev = JSON.parse(line.slice(5));
                  if (ev.type === 'content_block_delta' && ev.delta && ev.delta.type === 'text_delta') await w.write(enc.encode(ev.delta.text));
                } catch (_) {}
              }
            }
          } finally { await w.close().catch(() => {}); }
        })();
        return new Response(readable, { headers: { ...cors, 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });
      }

      // ---- owner only ----
      if (url.pathname.startsWith('/admin/')) {
        const auth = req.headers.get('authorization') || '';
        if (!env.ADMIN_KEY || auth !== 'Bearer ' + env.ADMIN_KEY) return json({ error: 'unauthorized' }, 401);

        if (url.pathname === '/admin/codes' && req.method === 'POST') {
          const b = await req.json().catch(() => ({}));
          const plans = Math.max(1, Math.min(500, parseInt(b.plans, 10) || 5));
          const code = newCode();
          await env.MP.put('code:' + code, String(plans), { metadata: { created: Date.now(), note: clean(b.note, 80) } });
          return json({ code, plans });
        }
        if (url.pathname === '/admin/codes' && req.method === 'GET') {
          const list = await env.MP.list({ prefix: 'code:' });
          const out = [];
          for (const k of list.keys) {
            const v = await env.MP.get(k.name);
            out.push({ code: k.name.slice(5), left: +v || 0, created: k.metadata && k.metadata.created || null, note: k.metadata && k.metadata.note || '' });
          }
          out.sort((a, b) => (b.created || 0) - (a.created || 0));
          return json({ codes: out });
        }
      }
      return json({ error: 'not_found' }, 404);
    } catch (e) {
      return json({ error: 'server_error' }, 500);
    }
  },
};

async function quota(env, dev, code) {
  const used = dev ? (+(await env.MP.get('dev:' + dev)) || 0) : FREE;
  let paid = 0, codeValid = false;
  if (code) {
    const v = await env.MP.get('code:' + code);
    if (v !== null) { paid = Math.max(0, +v || 0); codeValid = paid > 0; }
  }
  return { free: Math.max(0, FREE - used), paid, codeValid };
}

async function rateOk(env, ip) {
  const key = 'ip:' + ip + ':' + Math.floor(Date.now() / 60000);
  const n = +(await env.MP.get(key)) || 0;
  if (n >= 5) return false;
  await env.MP.put(key, String(n + 1), { expirationTtl: 120 });
  return true;
}

function clean(v, max) { return typeof v === 'string' ? v.trim().slice(0, max) : ''; }
function cleanCode(v) { return clean(v, 20).toUpperCase().replace(/[^A-Z0-9-]/g, ''); }
function newCode() {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', r = crypto.getRandomValues(new Uint8Array(8));
  const s = [...r].map(x => A[x % A.length]).join('');
  return s.slice(0, 4) + '-' + s.slice(4);
}
function sanitize(p) {
  const f = k => clean(p[k], 1200);
  return {
    name: f('name'), type: f('type'), stage: f('stage'), desc: f('desc'), aud: f('aud'), mkt: f('mkt'),
    bud: f('bud'), goal: f('goal'), dur: f('dur'), note: f('note'),
    ch: Array.isArray(p.ch) ? p.ch.slice(0, 15).map(x => clean(x, 40)).filter(Boolean) : [],
  };
}

function prompt(o){
return `أنت خبير تسويق سعودي محترف بخبرة 15 سنة في السوق السعودي والخليجي. اكتب خطة تسويقية عملية ومفصلة باللغة العربية (بأسلوب واضح، ويمكن استخدام لمسة خفيفة من اللهجة السعودية في أفكار المحتوى) مبنية على بيانات المشروع التالية فقط:

- اسم المشروع: ${o.name}
- نوع النشاط: ${o.type}
- المرحلة: ${o.stage}
- الوصف: ${o.desc}
- الجمهور المستهدف: ${o.aud||'غير محدد — اقترح الأنسب'}
- السوق/المدينة: ${o.mkt||'السعودية'}
- الميزانية الشهرية: ${o.bud?o.bud+' ريال':'غير محددة — اقترح ميزانية واقعية'}
- الهدف الرئيسي: ${o.goal}
- مدة الخطة: ${o.dur}
- القنوات المفضلة: ${o.ch.length?o.ch.join('، '):'غير محددة — اختر الأنسب'}
- ملاحظات: ${o.note||'لا يوجد'}

اكتب بصيغة Markdown بهذه الأقسام بالترتيب، باستخدام ## للعناوين:
## الخلاصة — 3 إلى 4 أسطر: الاستراتيجية الأساسية وأهم 3 خطوات تبدأ فيها هذا الأسبوع.
## تحليل SWOT — جدول مختصر.
## شخصيات العملاء — 2 إلى 3 شخصيات (اسم، عمر، احتياج، وين يتواجد أونلاين، وش يقنعه).
## الرسالة والتموضع — جملة التموضع، 3 رسائل تسويقية رئيسية، ونبرة الصوت.
## القنوات التسويقية — لكل قناة: ليش مناسبة، نوع المحتوى، عدد المنشورات أسبوعياً.
## أفكار محتوى جاهزة — 10 أفكار محددة وقابلة للتنفيذ فوراً (فكرة + صيغة + قناة).
## توزيع الميزانية — جدول بالريال والنسبة لكل بند، ومجموعه يساوي الميزانية الشهرية بالضبط.
## الجدول الزمني — جدول مقسم على مدة الخطة (أسابيع لشهر واحد، أشهر لما هو أطول) مع المهام.
## المواسم والفرص — المناسبات السعودية القريبة المناسبة للمشروع (رمضان، العيد، اليوم الوطني، يوم التأسيس، العودة للمدارس، موسم الرياض… حسب الصلة).
## مؤشرات الأداء — جدول: المؤشر، الهدف الرقمي الواقعي، أداة القياس.
## أخطاء تجنبها — 4 نقاط.

كن محدداً وعملياً وواقعياً بالأرقام، وتجنب الكلام العام. لا تضف مقدمة أو خاتمة خارج هذه الأقسام.`}
