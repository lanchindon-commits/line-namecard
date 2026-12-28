// 電子名片客戶表單：LIFF 送出 → 驗證 LINE 登入 → 存照片 → 產生未公開的名片草稿 → 寫入收件表 → 透過 Make 通知 LAN
const LIFF_CHANNEL_ID = "2013360912";
const LIFF_URL = "https://liff.line.me/2013360912-qxw0LPjh";
const ALLOWED_ORIGIN = "https://lanchindon-commits.github.io";
const TEST_MODE = false; // 要測試時改成 true，form.html 的 TEST_MODE 要一起改
const MAX_PER_DAY = 5;
const MAX_PHOTO_BYTES = 1_500_000;

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const BASE_PRICE = 3000, ADDON_PRICE = 500; // 和 form.html 一致
const db = { apikey: SERVICE_KEY, Authorization: "Bearer " + SERVICE_KEY };

const cors = {
  "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
  "Access-Control-Allow-Headers": "content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Vary": "Origin",
};

type Obj = Record<string, unknown>;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });
}

const str = (v: unknown, max: number) => typeof v === "string" ? v.trim().slice(0, max) : "";
const obj = (v: unknown): Obj => v && typeof v === "object" && !Array.isArray(v) ? v as Obj : {};

// 加購頁：ask 是按鈕按下後，用對方的 LINE 送出的文字
const ADDONS: Record<string, { label: string; button: string; ask: string }> = {
  works: { label: "作品或商品", button: "💬 詢問商品", ask: "您好，我想詢問您的作品或商品" },
  store: { label: "門市資訊", button: "📍 地圖導航", ask: "" },
  second: { label: "第二事業", button: "💬 了解更多", ask: "您好，我想了解" },
  hobby: { label: "興趣或社團", button: "💬 跟我聊聊", ask: "您好，我想了解" },
  promo: { label: "活動優惠", button: "🎁 詢問優惠", ask: "您好，我想詢問活動優惠" },
};

const count = (v: string, unit: string) => /^\d+$/.test(v) ? `${Number(v).toLocaleString("en-US")} ${unit}` : v;

// 年資滿 5 年以下（含 5 年）不放在名片上；看不懂的寫法照原文顯示
const showYears = (v: string) => {
  if (/^[半一二兩三四五]年?半?$/.test(v)) return false;
  const n = parseFloat(v);
  return v !== "" && (Number.isNaN(n) || n > 5);
};

function parseForm(b: Obj) {
  const services = (Array.isArray(b.services) ? b.services : []).slice(0, 5)
    .map((s) => ({ name: str(obj(s).name, 20), desc: str(obj(s).desc, 40) }))
    .filter((s) => s.name);
  const why = obj(b.why);
  const seen = new Set<string>();
  const addons = (Array.isArray(b.addons) ? b.addons : []).map((a) => {
    const o = obj(a);
    return { type: str(o.type, 10), title: str(o.title, 20), desc: str(o.desc, 80), address: str(o.address, 100) };
  }).filter((a) => a.type in ADDONS && !seen.has(a.type) && seen.add(a.type));
  return {
    name: str(b.name, 20),
    title: str(b.title, 30),
    org: str(b.org, 40),
    phone: str(b.phone, 20).replace(/[\s-]/g, ""),
    industry: str(b.industry, 20),
    tagline: str(b.tagline, 40),
    color: /^#[0-9A-Fa-f]{6}$/.test(str(b.color, 7)) ? str(b.color, 7) : "#1F3A68",
    addFriendUrl: str(b.addFriendUrl, 200),
    services,
    why: {
      years: str(why.years, 10),
      clients: str(why.clients, 20),
      licenses: str(why.licenses, 100),
      other: str(why.other, 80),
    },
    addons,
    note: str(b.note, 300),
  };
}
type Form = ReturnType<typeof parseForm>;

// 回傳第一個不合格的欄位；全部合格回傳 null
function invalidField(f: Form, photos: Record<string, Uint8Array>): string | null {
  if (!f.name) return "name";
  if (!f.title) return "title";
  if (!f.org) return "org";
  if (!f.industry) return "industry";
  if (!/^0\d{8,9}$/.test(f.phone)) return "phone";
  if (!/^https:\/\/(line\.me|lin\.ee)\/\S+$/.test(f.addFriendUrl)) return "addFriendUrl";
  if (!photos.profile) return "photo_profile";
  if (f.services.length < 3) return "services";
  if (!Object.values(f.why).some(Boolean)) return "why";
  for (const a of f.addons) {
    if (!a.title) return "addon_" + a.type;
    if (a.type === "store" ? !a.address : !photos[a.type]) return "addon_" + a.type;
  }
  return null;
}

function decodeJpeg(v: unknown): Uint8Array | null {
  if (typeof v !== "string") return null;
  const b64 = v.replace(/^data:image\/jpeg;base64,/, "");
  if (b64.length > MAX_PHOTO_BYTES * 1.4) return null;
  try {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes.length <= MAX_PHOTO_BYTES ? bytes : null;
  } catch {
    return null;
  }
}

function buildCard(f: Form, img: Record<string, string>, id: string) {
  const url = `${LIFF_URL}?id=${id}`;
  const asks: Obj = { chat: { title: "跟我聊聊", greeting: "您好，我想跟您聊聊" } };
  asks.booking = {
    title: "預約諮詢",
    greeting: "您好，我想預約諮詢",
    groups: [
      { label: "想了解的項目", multi: true, options: [...f.services.map((s) => s.name), "還不確定，想先聊聊"] },
      { label: "方便聯絡的時間", multi: false, options: ["平日白天", "平日晚上", "週末"] },
    ],
  };

  const profile: Obj = {
    type: "profile", image: img.profile, ratio: "1:1",
    name: f.name, title: f.title, org: f.org,
    buttons: [{ label: "📞 打電話給我", uri: "tel:" + f.phone }],
  };
  if (f.tagline) profile.tagline = f.tagline;

  const stats: string[][] = [];
  if (showYears(f.why.years)) stats.push([count(f.why.years, "年"), "相關經驗"]);
  if (f.why.clients) stats.push([count(f.why.clients, "位"), "服務客戶"]);
  const lines: string[] = [];
  if (f.why.licenses) lines.push("證照：" + f.why.licenses);
  if (f.why.other) lines.push(f.why.other);
  // 只填了年資又不顯示時，補一句，避免整頁空白（LINE 不接受空的內容）
  if (!stats.length && !lines.length) lines.push("先聽您的需求，再給建議。");

  const addonPages = f.addons.map((a) => {
    const def = ADDONS[a.type];
    let button: Obj;
    if (a.type === "store") {
      button = { label: def.button, uri: "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(a.address) };
    } else {
      const greeting = def.ask === "您好，我想了解" ? def.ask + a.title : def.ask;
      asks[a.type] = { title: a.title, greeting };
      button = { label: def.button, ask: a.type };
    }
    const text = [a.address, a.desc].filter(Boolean);
    if (!img[a.type]) {
      return { type: "list", title: a.title, items: text.map((t, i) => [i === 0 && a.address ? "📍" : "✅", t]), buttons: [button] };
    }
    return { type: "photo", image: img[a.type], ratio: "1:1", title: a.title, lines: text, buttons: [button] };
  });

  return {
    name: f.name,
    color: f.color,
    altText: `${f.name}｜${f.org} ${f.title} 的名片`,
    pages: [
      profile,
      {
        type: "list", title: "服務項目",
        items: f.services.map((s) => s.desc ? ["✅", s.name, s.desc] : ["✅", s.name]),
        buttons: [{ label: "📅 預約諮詢", ask: "booking" }],
      },
      { type: "stats", title: "為什麼找我", stats, lines, buttons: [{ label: "💬 跟我聊聊", ask: "chat" }] },
      ...addonPages,
      {
        type: "cta", icon: "🤝", title: "把我分享給您的好友", lines: [],
        buttons: [{ label: "📤 分享給好友", uri: url + "&mode=mini" }],
      },
    ],
    asks,
    mini: {
      name: f.name, title: `${f.org} ${f.title}`, avatar: img.profile, addFriendUrl: f.addFriendUrl,
      buttons: [{ label: "➕ 加我好友＋看完整名片", uri: url + "&mode=addfriend" }],
    },
  };
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

async function readValue(table: string, column: string, key: string): Promise<string> {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/${table}?select=value&${column}=eq.${key}`, { headers: db });
  return r.ok ? (await r.json())[0]?.value ?? "" : "";
}

// 通知所有還沒通知過的收件；上次傳失敗的會在下一次一起補傳
async function notifyPending() {
  const webhook = await readValue("app_settings", "key", "namecard_notify_webhook");
  if (!webhook) return { sent: 0, failed: 0, error: "not_configured" };
  const table = `${SUPABASE_URL}/rest/v1/namecard_submissions`;
  const r = await fetch(`${table}?select=id,form,is_test&notified_at=is.null&order=created_at&limit=10`, { headers: db });
  if (!r.ok) return { sent: 0, failed: 0, error: "read_failed" };
  let sent = 0, failed = 0;
  for (const s of await r.json() as { id: string; form: Form; is_test: boolean }[]) {
    // 先標記再傳，避免兩個人同時送出時重複通知
    const mark = (value: string | null, filter: string) => fetch(`${table}?id=eq.${s.id}${filter}`, {
      method: "PATCH",
      headers: { ...db, "Content-Type": "application/json", Prefer: "return=representation" },
      body: JSON.stringify({ notified_at: value }),
    });
    const claim = await mark(new Date().toISOString(), "&notified_at=is.null");
    if (!claim.ok || !(await claim.json()).length) continue;
    const f = s.form;
    const extra = f.addons.map((a) => ADDONS[a.type].label);
    const rows = [
      ["姓名", f.name],
      ["單位", `${f.org} ${f.title}`],
      ["行業", f.industry],
      ["電話", f.phone],
      ["加購", extra.length ? extra.join("、") : "無"],
      ["其他需求", f.note || "無"],
      ["預估費用", `${(BASE_PRICE + extra.length * ADDON_PRICE).toLocaleString("en-US")} 元`],
    ];
    const html = `<p>有人填好電子名片資料了。</p><table cellpadding="6">${
      rows.map(([k, v]) => `<tr><td style="color:#666">${k}</td><td><b>${esc(v)}</b></td></tr>`).join("")
    }</table><p>確認收款後，跟 Claude 說「製作 ${esc(f.name)} 的名片」。</p>`;
    const push = await fetch(webhook, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ subject: `📇 ${s.is_test ? "【測試】" : ""}電子名片新表單：${f.name}（${f.org}）`, html }),
    });
    if (push.ok) sent++;
    else {
      failed++;
      console.error("notify webhook failed", s.id, push.status, await push.text());
      await mark(null, "");
    }
  }
  return { sent, failed };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (req.method !== "POST") return json({ error: "method" }, 405);
  if (Number(req.headers.get("content-length") || 0) > 14_000_000) return json({ error: "too_large" }, 413);

  let body: Obj;
  try {
    body = obj(await req.json());
  } catch {
    return json({ error: "bad_json" }, 400);
  }

  // 內部用：補傳通知，金鑰在 app_secrets
  const notifyKey = str(body.notify_key, 100);
  if (notifyKey) {
    if (notifyKey !== await readValue("app_secrets", "name", "namecard_notify_key")) return json({ error: "forbidden" }, 403);
    return json(await notifyPending());
  }

  // 1) 驗證 LINE 登入
  const token = str(body.access_token, 4000);
  if (!token) return json({ error: "no_token" }, 401);
  const v = await fetch("https://api.line.me/oauth2/v2.1/verify?access_token=" + encodeURIComponent(token));
  if (!v.ok) return json({ error: "token_invalid" }, 401);
  const vj = await v.json();
  if (String(vj.client_id) !== LIFF_CHANNEL_ID || !(vj.expires_in > 0)) return json({ error: "token_wrong_channel" }, 401);
  const p = await fetch("https://api.line.me/v2/profile", { headers: { Authorization: "Bearer " + token } });
  if (!p.ok) return json({ error: "profile_failed" }, 401);
  const profile = await p.json();

  // 2) 檢查欄位
  if (body.consent !== true) return json({ error: "invalid", field: "consent" }, 400);
  const f = parseForm(body);
  const photos: Record<string, Uint8Array> = {};
  for (const [key, val] of Object.entries(obj(body.photos))) {
    if (key !== "profile" && key !== "logo" && !f.addons.some((a) => a.type === key)) continue;
    const bytes = decodeJpeg(val);
    if (!bytes) return json({ error: "invalid", field: "photo_" + key }, 400);
    photos[key] = bytes;
  }
  const bad = invalidField(f, photos);
  if (bad) return json({ error: "invalid", field: bad }, 400);

  // 3) 防連點與濫用
  const since = new Date(Date.now() - 86_400_000).toISOString();
  const recent = await fetch(
    `${SUPABASE_URL}/rest/v1/namecard_submissions?select=created_at,owner_name&line_user_id=eq.${encodeURIComponent(profile.userId)}&created_at=gte.${encodeURIComponent(since)}`,
    { headers: db },
  );
  if (!recent.ok) return json({ error: "save_failed" }, 500);
  const rows: { created_at: string; owner_name: string }[] = await recent.json();
  if (rows.some((r) => r.owner_name === f.name && Date.now() - Date.parse(r.created_at) < 60_000)) return json({ ok: true, duplicate: true });
  if (rows.length >= MAX_PER_DAY) return json({ error: "too_many" }, 429);

  // 4) 存照片（路徑含隨機碼，外人猜不到）
  const submissionId = crypto.randomUUID();
  const cardId = "n" + submissionId.slice(0, 8) + "-draft";
  const img: Record<string, string> = {};
  for (const [key, bytes] of Object.entries(photos)) {
    const path = `namecard-photos/${submissionId}/${key}.jpg`;
    const up = await fetch(`${SUPABASE_URL}/storage/v1/object/${path}`, {
      method: "POST",
      headers: { ...db, "Content-Type": "image/jpeg" },
      body: bytes,
    });
    if (!up.ok) {
      console.error("photo upload failed", key, up.status, await up.text());
      return json({ error: "save_failed" }, 500);
    }
    img[key] = `${SUPABASE_URL}/storage/v1/object/public/${path}`;
  }

  // 5) 先寫收件表，再產生草稿。草稿 active=false，付款後才由我們打開
  const post = (table: string, row: Obj) => fetch(`${SUPABASE_URL}/rest/v1/${table}`, {
    method: "POST",
    headers: { ...db, "Content-Type": "application/json", Prefer: "return=minimal" },
    body: JSON.stringify(row),
  });
  const ins = await post("namecard_submissions", {
    id: submissionId, card_id: cardId, line_user_id: profile.userId, line_display_name: profile.displayName ?? null,
    owner_name: f.name, industry: f.industry, form: f, photos: img,
    consent_at: new Date().toISOString(), is_test: TEST_MODE,
  });
  if (!ins.ok) {
    console.error("submission insert failed", ins.status, await ins.text());
    return json({ error: "save_failed" }, 500);
  }
  const card = await post("business_cards", {
    id: cardId, owner_name: f.name + "（表單草稿）", template: f.industry, active: false,
    data: buildCard(f, img, cardId), note: "namecard_submissions " + submissionId,
  });
  // 收件已存，草稿失敗可以之後補做，不讓客戶重填
  if (!card.ok) console.error("draft insert failed", submissionId, card.status, await card.text());

  // 6) 通知失敗不影響客戶送出
  try {
    await notifyPending();
  } catch (e) {
    console.error("notify failed", e);
  }

  return json({ ok: true });
});
