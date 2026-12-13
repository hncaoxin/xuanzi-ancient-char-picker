#!/usr/bin/env bash
set -u
APP=/opt/pick-platform

echo "== schema: audit_logs =="
cd "$APP/server" && node -e '
const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync("data/app.db");
console.log(db.prepare("PRAGMA table_info(audit_logs)").all().map(c=>c.name).join(","));
const rows = db.prepare("SELECT id,actor_role,actor_name,action,actor_ip,created_at FROM audit_logs ORDER BY id DESC LIMIT 8").all();
console.log(JSON.stringify(rows, null, 1));
console.log("with_ip", db.prepare("SELECT COUNT(*) c FROM audit_logs WHERE actor_ip IS NOT NULL AND actor_ip<>\"\"").get().c, "total", db.prepare("SELECT COUNT(*) c FROM audit_logs").get().c);
const dist = db.prepare("SELECT actor_ip, COUNT(*) c FROM audit_logs GROUP BY actor_ip ORDER BY c DESC LIMIT 5").all();
console.log("ip_dist", JSON.stringify(dist));
' 2>&1 | grep -v ExperimentalWarning

echo "== server code audit ip =="
grep -n "actor_ip" "$APP/server/src/index.js" | head -8
grep -n "actor_ip" "$APP/server/src/db.js" | head -8

echo "== static admin files =="
ls -la /var/www/pick-admin/ 2>/dev/null
grep -n "外网IP\|actor_ip" /var/www/pick-admin/*.html 2>/dev/null | head -12

echo "== live audit api shape (admin login) =="
cd "$APP/server" && NODE_TLS_REJECT_UNAUTHORIZED=0 ADMIN_USER=$(grep -E '^ADMIN_NICKNAME=' .env | cut -d= -f2-) ADMIN_PASS=$(grep -E '^ADMIN_PASSWORD=' .env | cut -d= -f2-) node -e '
const user=process.env.ADMIN_USER, pass=process.env.ADMIN_PASS;
(async()=>{
  const b="https://127.0.0.1:3000";
  const r=await fetch(b+"/api/admin/login",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({username:user,password:pass})});
  const d=await r.json();
  if(!d.token){console.log("LOGIN_FAIL",r.status,JSON.stringify(d));process.exit(1);}
  const a=await fetch(b+"/api/admin/audits?page=1&pageSize=3",{headers:{Authorization:"Bearer "+d.token}});
  const ad=await a.json();
  console.log("status",a.status,"total",ad.total);
  console.log(JSON.stringify((ad.items||[]).slice(0,3),null,1));
  const me=await fetch(b+"/api/admin/audits?page=1&pageSize=1&q=127.0.0.1",{headers:{Authorization:"Bearer "+d.token}});
  const md=await me.json();
  console.log("search_by_ip_total",md.total);
})();
' 2>&1 | grep -v "NODE_TLS\|trace-warnings" || true
