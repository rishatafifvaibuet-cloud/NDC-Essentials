import { getStore } from "@netlify/blobs";
import crypto from "node:crypto";

const json = (o, s = 200) =>
  new Response(JSON.stringify(o), {
    status: s,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });

const store = () => getStore({ name: "ndc-essentials", consistency: "strong" });
const secret = () => process.env.TOKEN_SECRET || "";

const admins = () =>
  (process.env.ADMIN_USERS || "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean)
    .map((x) => {
      const i = x.indexOf(":");
      return [x.slice(0, i), x.slice(i + 1)];
    })
    .filter((a) => a[0] && a[1]);

const h = (v) => crypto.createHash("sha256").update(String(v)).digest();
const safeEq = (a, b) => crypto.timingSafeEqual(h(a), h(b));

function sign(user) {
  const body = Buffer.from(JSON.stringify({ u: user, exp: Date.now() + 12 * 3600e3 })).toString("base64url");
  const sig = crypto.createHmac("sha256", secret()).update(body).digest("base64url");
  return body + "." + sig;
}

function verify(req) {
  const a = req.headers.get("authorization") || "";
  const t = a.startsWith("Bearer ") ? a.slice(7) : "";
  const [b, sig] = t.split(".");
  if (!b || !sig || !secret()) return null;
  const want = crypto.createHmac("sha256", secret()).update(b).digest("base64url");
  if (!safeEq(sig, want)) return null;
  try {
    const p = JSON.parse(Buffer.from(b, "base64url").toString());
    if (!(p.exp > Date.now())) return null;
    if (!admins().some((x) => x[0] === p.u)) return null;
    return p;
  } catch {
    return null;
  }
}

const ALLOWED = {
  "application/pdf": 1,
  "image/png": 1,
  "image/jpeg": 1,
  "image/webp": 1,
  "image/gif": 1,
  "text/plain": 1,
  "application/msword": 1,
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": 1,
};
const INLINE = /^(application\/pdf|image\/(png|jpeg|webp|gif))$/;
const ROUTE = /^[a-z0-9-]{1,120}$/;
const FID = /^[a-f0-9]{32}$/;

const getContent = async () => (await store().get("content", { type: "json" })) || {};
const saveContent = (c) => store().setJSON("content", c);

function cleanItem(b) {
  const title = typeof b.title === "string" ? b.title.trim().slice(0, 200) : "";
  const text = typeof b.text === "string" ? b.text.slice(0, 20000) : "";
  if (!title) throw new Error("Title is required");
  let link = "";
  if (typeof b.link === "string") {
    const ls = b.link.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
    if (ls.length > 20) throw new Error("Max 20 links");
    for (const l of ls) if (l.length > 500 || !/^https:\/\/[^\s]+$/.test(l)) throw new Error("Each link must start with https://");
    link = ls.join("\n");
  }
  return { title, text, link };
}

async function checkFile(f) {
  if (!f || !FID.test(f.id || "")) throw new Error("Bad file");
  const meta = await store().getMetadata("f-" + f.id);
  if (!meta) throw new Error("File not found");
  return { id: f.id, name: meta.metadata?.name || "file", type: meta.metadata?.type || "application/octet-stream" };
}

const dropFile = (f) => (f ? store().delete("f-" + f.id).catch(() => {}) : null);

export default async (req) => {
  const url = new URL(req.url);
  const path = url.pathname.replace(/^\/api/, "") || "/";
  const m = req.method;
  try {
    // ---- public ----
    if (path === "/content" && m === "GET") return json(await getContent());

    if (path.startsWith("/file/") && m === "GET") {
      const id = path.slice(6);
      if (!FID.test(id)) return json({ error: "Not found" }, 404);
      const r = await store().getWithMetadata("f-" + id, { type: "arrayBuffer" });
      if (!r) return json({ error: "Not found" }, 404);
      const type = r.metadata?.type || "application/octet-stream";
      const name = encodeURIComponent(r.metadata?.name || "file");
      return new Response(r.data, {
        headers: {
          "Content-Type": type,
          "X-Content-Type-Options": "nosniff",
          "Content-Disposition": `${INLINE.test(type) ? "inline" : "attachment"}; filename*=UTF-8''${name}`,
          "Cache-Control": "public, max-age=31536000, immutable",
        },
      });
    }

    if (path === "/login" && m === "POST") {
      if (!secret() || !admins().length) return json({ error: "Server is not configured yet" }, 500);
      const b = await req.json().catch(() => ({}));
      const ok = admins().find((a) => safeEq(a[0], b.user || "") && safeEq(a[1], b.pass || ""));
      if (!ok) {
        await new Promise((r) => setTimeout(r, 800));
        return json({ error: "Wrong username or password" }, 401);
      }
      return json({ token: sign(ok[0]) });
    }

    // ---- admin only ----
    const me = verify(req);
    if (!me) return json({ error: "Please log in again" }, 401);

    if (path === "/me" && m === "GET") return json({ ok: true, user: me.u });

    if (path === "/upload" && m === "POST") {
      const type = (req.headers.get("content-type") || "").split(";")[0].trim();
      if (!ALLOWED[type]) return json({ error: "File type not allowed" }, 400);
      const buf = await req.arrayBuffer();
      if (!buf.byteLength) return json({ error: "Empty file" }, 400);
      if (buf.byteLength > 5 * 1024 * 1024) return json({ error: "File is over 5 MB" }, 413);
      let name = "file";
      try {
        name = decodeURIComponent(req.headers.get("x-file-name") || "file");
      } catch {}
      name = name.replace(/[^\w.\- ()]/g, "_").slice(0, 120);
      const id = crypto.randomBytes(16).toString("hex");
      await store().set("f-" + id, buf, { metadata: { type, name } });
      return json({ id, name, type });
    }

    if (path === "/drive-list" && m === "POST") {
      const b = await req.json();
      const raw = String(b.folder || "").trim();
      const id = (raw.match(/folders\/([\w-]{10,})/) || raw.match(/[?&]id=([\w-]{10,})/) || raw.match(/^([\w-]{10,})$/) || [])[1];
      if (!id) return json({ error: "Paste a Google Drive folder link" }, 400);
      const files = [];
      let calls = 0;
      const dec = (t) =>
        t.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
      async function list(fid, path, depth) {
        if (++calls > 30) return;
        const r = await fetch("https://drive.google.com/embeddedfolderview?id=" + fid, {
          headers: { "User-Agent": "Mozilla/5.0", "Accept-Language": "en" },
          signal: AbortSignal.timeout(7000),
        });
        if (!r.ok) throw new Error("Drive says " + r.status + ". Is the folder public?");
        const html = await r.text();
        const subs = [];
        for (const chunk of html.split('class="flip-entry"').slice(1)) {
          const href = chunk.match(/href="https:\/\/drive\.google\.com\/(file\/d|drive\/folders)\/([\w-]+)/);
          const title = chunk.match(/class="flip-entry-title">([^<]*)</);
          if (!href || !title) continue;
          const name = dec(title[1]).trim();
          if (href[1] === "file/d") {
            if (files.length < 300) files.push({ path, title: name, url: "https://drive.google.com/file/d/" + href[2] + "/view" });
          } else if (depth < 3) subs.push([href[2], name]);
        }
        await Promise.all(subs.map(([sid, name]) => list(sid, path.concat(name), depth + 1)));
      }
      await list(id, [], 0);
      if (!files.length) return json({ error: "No files found. Make the folder public (Anyone with the link)." }, 404);
      return json({ files });
    }

    if (path === "/items/bulk" && m === "POST") {
      const b = await req.json();
      if (!Array.isArray(b.items) || !b.items.length || b.items.length > 200) return json({ error: "Send 1 to 200 items" }, 400);
      const c = await getContent();
      for (const x of b.items) {
        if (!ROUTE.test(x.route || "")) throw new Error("Bad route");
        const item = { id: crypto.randomBytes(6).toString("hex"), ...cleanItem(x), at: Date.now(), file: null };
        c[x.route] = c[x.route] || [];
        if (c[x.route].length >= 200) throw new Error("Too many items here");
        c[x.route].push(item);
      }
      await saveContent(c);
      return json({ ok: true, count: b.items.length });
    }

    if (path === "/items" && m === "POST") {
      const b = await req.json();
      if (!ROUTE.test(b.route || "")) return json({ error: "Bad route" }, 400);
      const item = { id: crypto.randomBytes(6).toString("hex"), ...cleanItem(b), at: Date.now() };
      item.file = b.file ? await checkFile(b.file) : null;
      const c = await getContent();
      c[b.route] = c[b.route] || [];
      if (c[b.route].length >= 200) return json({ error: "Too many items here" }, 400);
      c[b.route].push(item);
      await saveContent(c);
      return json({ ok: true, item });
    }

    const im = path.match(/^\/items\/([a-f0-9]{12})$/);
    if (im && (m === "PUT" || m === "DELETE")) {
      const c = await getContent();
      for (const r of Object.keys(c)) {
        const i = c[r].findIndex((x) => x.id === im[1]);
        if (i < 0) continue;
        const old = c[r][i];
        if (m === "DELETE") {
          c[r].splice(i, 1);
          if (!c[r].length) delete c[r];
          await saveContent(c);
          await dropFile(old.file);
          return json({ ok: true });
        }
        const b = await req.json();
        const upd = { ...old, ...cleanItem(b) };
        if (b.file) {
          upd.file = await checkFile(b.file);
          if (old.file && old.file.id !== upd.file.id) await dropFile(old.file);
        }
        c[r][i] = upd;
        await saveContent(c);
        return json({ ok: true, item: upd });
      }
      return json({ error: "Not found" }, 404);
    }

    return json({ error: "Not found" }, 404);
  } catch (e) {
    return json({ error: e?.message && e.message.length < 80 ? e.message : "Server error" }, 400);
  }
};

export const config = { path: "/api/*" };
