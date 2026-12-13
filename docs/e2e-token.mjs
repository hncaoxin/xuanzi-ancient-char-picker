const BASE='http://localhost:3001';
const creds={nickname:'e2e_pick',password:'test123456'};
async function main(){
  let r=await fetch(BASE+'/api/auth/register',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:'端到端测试',nickname:creds.nickname,password:creds.password,age:30,user_type:'业余书法爱好者',study_years:'3-5年',level:'入门'})});
  let d=await r.json();
  if(!r.ok){ r=await fetch(BASE+'/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(creds)}); d=await r.json(); }
  if(!r.ok) throw new Error(JSON.stringify(d));
  console.log(d.token);
}
main().catch(e=>{console.error(e);process.exit(1)});
