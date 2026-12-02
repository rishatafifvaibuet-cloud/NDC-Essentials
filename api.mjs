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
const own = (o, k) => (o && Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined);

// ---- login tokens ----
// Normal login lasts 12 hours. "Keep me logged in" lasts 30 days and renews itself while you keep using the site.
const HOUR = 3600e3;
const DAY = 24 * HOUR;

function sign(user, remember) {
  const body = Buffer.from(
    JSON.stringify({ u: user, r: remember ? 1 : 0, exp: Date.now() + (remember ? 30 * DAY : 12 * HOUR) })
  ).toString("base64url");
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
const IMAGE = /^image\/(png|jpeg|webp|gif)$/;
const ROUTE = /^[a-z0-9-]{1,240}$/;
const KEY = /^[a-z0-9-]{1,40}$/;
const NID = /^[a-z0-9-]{1,40}$/;
const FID = /^[a-f0-9]{32}$/;
const MAX_ITEMS = 200;

const getContent = async () => (await store().get("content", { type: "json" })) || {};
const saveContent = (c) => store().setJSON("content", c);

// ---- site settings: edited texts, photos, habits, renamed / removed / added folders ----
const getSite = async () => {
  const s = (await store().get("site", { type: "json" })) || {};
  s.texts = s.texts || {};
  s.images = s.images || {};
  if (!Array.isArray(s.steps)) s.steps = null;
  s.tree = s.tree || {};
  s.tree.nodes = s.tree.nodes || {};
  s.tree.added = s.tree.added || {};
  return s;
};
const saveSite = (s) => store().setJSON("site", s);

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

const str = (v, max, name) => {
  if (typeof v !== "string") throw new Error(name + " must be text");
  if (v.length > max) throw new Error(name + " is too long");
  return v;
};

async function applySite(ops) {
  const s = await getSite();
  let c = null;
  const drop = [];
  for (const o of ops) {
    if (!o || typeof o !== "object") throw new Error("Bad request");
    switch (o.op) {
      case "text": {
        if (!KEY.test(o.key || "")) throw new Error("Bad key");
        if (o.value === null) delete s.texts[o.key];
        else s.texts[o.key] = str(o.value, 2000, "Text");
        break;
      }
      case "image": {
        if (!KEY.test(o.key || "")) throw new Error("Bad key");
        const old = own(s.images, o.key);
        if (o.file) {
          const f = await checkFile(o.file);
          if (!IMAGE.test(f.type)) throw new Error("Please pick an image");
          if (old && old.id !== f.id) drop.push(old);
          s.images[o.key] = f;
        } else {
          if (old) drop.push(old);
          delete s.images[o.key];
        }
        break;
      }
      case "steps": {
        if (o.value === null) {
          s.steps = null;
          break;
        }
        if (!Array.isArray(o.value) || o.value.length > 24) throw new Error("Max 24 habits");
        s.steps = o.value.map((x) => {
          const t = str(x?.t, 120, "Title").trim();
          if (!t) throw new Error("Title is required");
          return { t, d: str(x?.d ?? "", 500, "Text") };
        });
        break;
      }
      case "node": {
        if (!ROUTE.test(o.route || "")) throw new Error("Bad folder");
        const p = o.patch || {};
        const cur = { ...(own(s.tree.nodes, o.route) || {}) };
        if ("name" in p) {
          if (p.name === null) delete cur.name;
          else {
            const n = str(p.name, 80, "Name").trim();
            if (!n) throw new Error("Name is required");
            cur.name = n;
          }
        }
        if ("emoji" in p) {
          if (p.emoji === null) delete cur.emoji;
          else cur.emoji = str(p.emoji, 8, "Emoji").trim();
        }
        if ("desc" in p) {
          if (p.desc === null) delete cur.desc;
          else cur.desc = str(p.desc, 200, "Description");
        }
        if ("hidden" in p) {
          if (p.hidden === true) cur.hidden = true;
          else delete cur.hidden;
        }
        if (Object.keys(cur).length) {
          if (Object.keys(s.tree.nodes).length > 3000) throw new Error("Too many changes");
          s.tree.nodes[o.route] = cur;
        } else delete s.tree.nodes[o.route];
        break;
      }
      case "addNodes": {
        const parent = o.parent;
        if (parent !== "" && !ROUTE.test(parent || "")) throw new Error("Bad folder");
        if (!Array.isArray(o.nodes) || !o.nodes.length || o.nodes.length > 100) throw new Error("Add 1 to 100 folders");
        const list = [...(own(s.tree.added, parent) || [])];
        for (const n of o.nodes) {
          const id = n?.id || "";
          if (!NID.test(id)) throw new Error("Bad folder id");
          if (parent === "" && !id.startsWith("x-")) throw new Error("Bad folder id");
          const name = str(n.name, 80, "Name").trim();
          if (!name) throw new Error("Name is required");
          if (list.some((a) => a.id === id)) continue; // already there
          if (list.length >= 100) throw new Error("Too many folders here");
          list.push({ id, name });
          const route = parent ? parent + "-" + id : id;
          if (route.length > 240) throw new Error("Folder path is too long");
          const ex = {};
          if (n.emoji) ex.emoji = str(n.emoji, 8, "Emoji").trim();
          if (n.desc) ex.desc = str(n.desc, 200, "Description");
          if (Object.keys(ex).length) s.tree.nodes[route] = { ...(own(s.tree.nodes, route) || {}), ...ex };
        }
        s.tree.added[parent] = list;
        break;
      }
      case "delNode": {
        // permanently deletes a folder that was added by an admin (built-in folders are hidden instead)
        const list = own(s.tree.added, o.parent);
        const i = list ? list.findIndex((a) => a.id === o.id) : -1;
        if (i < 0) throw new Error("Folder not found");
        const route = o.parent ? o.parent + "-" + o.id : o.id;
        const inTree = (r) => r === route || r.startsWith(route + "-");
        list.splice(i, 1);
        if (!list.length) delete s.tree.added[o.parent];
        for (const k of Object.keys(s.tree.nodes)) if (inTree(k)) delete s.tree.nodes[k];
        for (const k of Object.keys(s.tree.added)) if (inTree(k)) delete s.tree.added[k];
        c = c || (await getContent());
        for (const k of Object.keys(c)) {
          if (!inTree(k)) continue;
          for (const it of c[k]) if (it.file) drop.push(it.file);
          delete c[k];
        }
        break;
      }
      default:
        throw new Error("Unknown change");
    }
  }
  await saveSite(s);
  if (c) await saveContent(c);
  for (const f of drop) await dropFile(f);
  return s;
}

export default async (req) => {
  const url = new URL(req.url);
  const path = url.pathname.replace(/^\/api/, "") || "/";
  const m = req.method;
  try {
    // ---- public ----
    if (path === "/content" && m === "GET") return json(await getContent());
    if (path === "/site" && m === "GET") return json(await getSite());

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
      return json({ token: sign(ok[0], b.remember === true), user: ok[0] });
    }

    // ---- admin only ----
    const me = verify(req);
    if (!me) return json({ error: "Please log in again" }, 401);

    if (path === "/me" && m === "GET") {
      const out = { ok: true, user: me.u };
      // "keep me logged in" sessions renew themselves, so you stay in as long as you keep visiting
      if (me.r && me.exp - Date.now() < 15 * DAY) out.token = sign(me.u, true);
      return json(out);
    }

    if (path === "/site" && m === "POST") {
      const b = await req.json();
      if (!Array.isArray(b.ops) || !b.ops.length || b.ops.length > 200) return json({ error: "Nothing to save" }, 400);
      return json({ ok: true, site: await applySite(b.ops) });
    }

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
        const cur = own(c, x.route) || [];
        if (cur.length >= MAX_ITEMS) throw new Error("Too many items here");
        cur.push(item);
        c[x.route] = cur;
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
      const cur = own(c, b.route) || [];
      if (cur.length >= MAX_ITEMS) return json({ error: "Too many items here" }, 400);
      cur.push(item);
      c[b.route] = cur;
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
        } else if (b.removeFile === true && old.file) {
          await dropFile(old.file);
          upd.file = null;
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
