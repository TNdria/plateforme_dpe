// Usage: node tmp/sh.cjs "command" [timeout_ms]
const fs=require("fs");const WebSocket=require("ws");
const cookie=fs.readFileSync("/tmp/cj.txt","utf8").split("\n").filter(l=>l&&(!l.startsWith("#")||l.startsWith("#HttpOnly_"))).map(l=>l.replace(/^#HttpOnly_/,"").split("\t")).filter(p=>p.length>=7).map(p=>p[5]+"="+p[6]).join("; ");
const xsrf=decodeURIComponent((cookie.match(/_xsrf=([^;]+)/)||[])[1]||"");
const cmd=process.argv[2]; const timeout=Number(process.argv[3]||120000);
const strip=s=>s.replace(/\u001b\][^\u0007]*\u0007/g,"").replace(/\u001b\[[0-9;?]*[a-zA-Z]/g,"").replace(/\r/g,"");
const M="@@END"+Date.now()+"@@";
(async()=>{
 const r=await fetch("http://102.16.234.114:11234/api/terminals",{method:"POST",headers:{Cookie:cookie,"X-XSRFToken":xsrf}});
 const {name}=await r.json();
 const ws=new WebSocket("ws://102.16.234.114:11234/terminals/websocket/"+name,{headers:{Cookie:cookie}});
 let buf="",done=false;
 const t=setTimeout(()=>{console.log(strip(buf));console.error("[timeout]");process.exit(124);},timeout);
 let sent=false; const send=()=>{if(sent)return;sent=true;ws.send(JSON.stringify(["stdin",cmd+"; echo "+M+"$?\n"]));};
 ws.on("open",()=>{console.error("[open]");setTimeout(send,300);});
 ws.on("close",(c,r)=>console.error("[close]",c,String(r)));
 ws.on("message",d=>{console.error("[raw]",d.toString().slice(0,160));
   let msgs; try{msgs=JSON.parse(d.toString());}catch{return;}
   for(const m of msgs){ if(m[0]==="setup"){send();continue;} if(m[0]!=="stdout")continue; buf+=m[1]; } console.error("[buf]",JSON.stringify(buf.slice(0,40)),buf.length);
   const txt=strip(buf); console.error("[i]",txt.lastIndexOf(M),"len",txt.length,"M",M);
   const i=txt.lastIndexOf(M);
   if(i<0||done)return;
   const after=txt.slice(i+M.length);
   console.error("[after]",JSON.stringify(after.slice(0,12)));
   if(!/^\d+\n/.test(after))return;
   done=true; clearTimeout(t);
   const body=txt.slice(0,i).split("\n").slice(1).join("\n");
   process.stdout.write(body.replace(/\n+$/,"")+"\n");
   const code=Number(after.split("\n")[0]);
   ws.close(); process.exit(code);
 });
 ws.on("error",e=>{console.error("ws",e.message);process.exit(1);});
})();
