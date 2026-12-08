// TEAMNOTE 푸시 발송 함수 (Supabase Edge Function, 이름: teamnote-push)
// - DB가 계산해 둔 알림 대기열(push_outbox)을 꺼내 각 기기로 Web Push를 보냄
// - 푸시 키(VAPID)는 처음 실행할 때 자동으로 만들어 DB(teamnote_private.settings)에 보관
// - 이미 해지된 기기(404/410)는 구독을 지움
// - 암호화는 표준 aes128gcm(RFC 8291), 서명은 VAPID(RFC 8292)를 브라우저 표준 Web Crypto로 직접 구현 (외부 라이브러리 없음)
// 이 함수는 대기열에 쌓인 알림만 보내므로 누가 불러도 다른 내용을 보낼 수 없음 → JWT 확인은 꺼 둠
import { createClient } from "npm:@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ||
  JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}").default;
const db = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { ...cors, "Content-Type": "application/json" } });

const b64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));
const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};
const enc = new TextEncoder();

// HKDF(SHA-256): salt, 입력 키, info → len 바이트
async function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, len: number) {
  const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, len * 8));
}

// RFC 8291 aes128gcm: 기기 공개키(p256dh)와 auth로 내용 암호화
async function encryptPayload(p256dh: string, auth: string, payload: Uint8Array) {
  const uaPublic = unb64url(p256dh), authSecret = unb64url(auth);
  if (uaPublic.length !== 65 || authSecret.length !== 16) throw new Error("잘못된 구독 키");
  const uaKey = await crypto.subtle.importKey("raw", uaPublic, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const as = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]) as CryptoKeyPair;
  const asPublic = new Uint8Array(await crypto.subtle.exportKey("raw", as.publicKey));
  const ecdhSecret = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey }, as.privateKey, 256));
  const ikm = await hkdf(authSecret, ecdhSecret, concat(enc.encode("WebPush: info\0"), uaPublic, asPublic), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, enc.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, enc.encode("Content-Encoding: nonce\0"), 12);
  const aesKey = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, aesKey, concat(payload, new Uint8Array([2]))));
  const header = new Uint8Array(21);
  header.set(salt, 0); new DataView(header.buffer).setUint32(16, 4096); header[20] = 65;
  return concat(header, asPublic, cipher);
}

// RFC 8292 VAPID: 푸시 서비스에 보낼 서명(JWT)
async function vapidAuth(endpoint: string, v: Vapid) {
  const jwtHeader = b64url(enc.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = b64url(enc.encode(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: v.subject })));
  const key = await crypto.subtle.importKey("jwk", v.privateJWK, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, enc.encode(`${jwtHeader}.${claims}`)));
  return `vapid t=${jwtHeader}.${claims}.${b64url(sig)}, k=${v.publicKey}`;
}

type Vapid = { publicKey: string; privateJWK: JsonWebKey; subject: string };
let cached: Vapid | null = null;

async function rpc<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await db.rpc(name, args);
  if (error) throw new Error(`${name}: ${error.message}`);
  return data as T;
}

// 푸시 키가 없으면 만들어 저장. 동시에 두 번 만들어도 먼저 저장된 키를 씀
async function getVapid(): Promise<Vapid> {
  if (cached) return cached;
  const read = async () => Object.fromEntries((await rpc<{ key: string; value: string }[]>("push_settings_get")).map((r) => [r.key, r.value]));
  let s = await read();
  if (!s.vapid_public || !s.vapid_private_jwk) {
    const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]) as CryptoKeyPair;
    const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
    const raw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
    await rpc("push_settings_init", { p_key: "vapid_private_jwk", p_value: JSON.stringify(jwk) });
    await rpc("push_settings_init", { p_key: "vapid_public", p_value: b64url(raw) });
    s = await read();
  }
  cached = {
    publicKey: s.vapid_public,
    privateJWK: JSON.parse(s.vapid_private_jwk),
    subject: s.vapid_subject || "https://hsc0306-hub.github.io/TEAMNOTE/",
  };
  return cached;
}

type Job = { id: number; user_id: string; title: string; body: string; url: string; tag: string };
type Sub = { user_id: string; endpoint: string; p256dh: string; auth: string };

async function sendOne(v: Vapid, job: Job, sub: Sub): Promise<"sent" | "gone" | "failed"> {
  try {
    const body = await encryptPayload(sub.p256dh, sub.auth, enc.encode(JSON.stringify({ title: job.title, body: job.body, url: job.url, tag: job.tag })));
    const res = await fetch(sub.endpoint, {
      method: "POST",
      headers: {
        "Content-Encoding": "aes128gcm",
        "Content-Type": "application/octet-stream",
        TTL: String(60 * 60 * 24),
        Urgency: "high",
        Authorization: await vapidAuth(sub.endpoint, v),
      },
      body,
    });
    await res.body?.cancel();
    if (res.status === 404 || res.status === 410) return "gone";
    return res.ok ? "sent" : "failed";
  } catch (e) {
    console.error("push failed", sub.endpoint.slice(0, 60), String(e));
    return "failed";
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const v = await getVapid();
    // 앱이 처음 푸시를 켤 때 공개 키를 받아 감
    if (new URL(req.url).searchParams.get("init")) return json({ publicKey: v.publicKey });
    let sent = 0, failed = 0, gone = 0;
    for (let round = 0; round < 5; round++) {
      const jobs = await rpc<Job[]>("push_claim", { max_rows: 100 });
      if (!jobs.length) break;
      const subs = await rpc<Sub[]>("push_subscriptions_for", { uids: [...new Set(jobs.map((j) => j.user_id))] });
      const dead = new Set<string>();
      await Promise.all(jobs.map(async (job) => {
        for (const sub of subs.filter((s) => s.user_id === job.user_id)) {
          const r = await sendOne(v, job, sub);
          if (r === "sent") sent++; else if (r === "gone") { gone++; dead.add(sub.endpoint); } else failed++;
        }
      }));
      for (const endpoint of dead) await rpc("push_drop_subscription", { target_endpoint: endpoint });
      await rpc("push_done", { ids: jobs.map((j) => j.id) });
    }
    return json({ ok: true, sent, failed, removedDevices: gone });
  } catch (e) {
    console.error(e);
    return json({ ok: false, error: String(e) }, 500);
  }
});
