#!/usr/bin/env bash
set -u
APP=/opt/pick-platform
cd "$APP/server" || exit 1
echo "== db counts after deploy =="
node -e '
const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync("data/app.db");
for (const t of ["users","admins","characters","images","selections","progress","audit_logs"]) {
  try { console.log(t, db.prepare(`SELECT COUNT(*) c FROM ${t}`).get().c); } catch (e) { console.log(t, "ERR", e.message); }
}
const u = db.prepare("SELECT id,nickname FROM users ORDER BY id").all();
console.log("users_list", JSON.stringify(u));
const p = db.prepare("SELECT status, COUNT(*) c FROM progress GROUP BY status").all();
console.log("progress_by_status", JSON.stringify(p));
' 2>&1 | grep -v ExperimentalWarning
echo "== service =="
systemctl is-active pick-platform
systemctl show pick-platform -p ActiveEnterTimestamp --value
echo "== git =="
cd "$APP" && git log -1 --oneline && git status -sb | head -3
echo "== dist-old kept =="
ls -d /opt/pick-platform/web/dist-old-* /tmp/web-dist-* 2>/dev/null
echo "== smoke user gone? =="
node -e '
const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync("/opt/pick-platform/server/data/app.db");
console.log("deploy_smoke users:", db.prepare("SELECT COUNT(*) c FROM users WHERE nickname LIKE ?").get("deploy_smoke_%").c);
' 2>&1 | grep -v ExperimentalWarning
