const fs=require("fs");const WebSocket=require("ws");
const cookie=fs.readFileSync("/tmp/cj.txt","utf8").split("\n").filter(l=>l&&(!l.startsWith("#")||l.startsWith("#HttpOnly_"))).map(l=>l.replace(/^#HttpOnly_/,"").split("\t")).filter(p=>p.length>=7).map(p=>p[5]+"="+p[6]).join("; ");
const xsrf=decodeURIComponent((cookie.match(/_xsrf=([^;]+)/)||[])[1]||"");
(async()=>{
 const r=await fetch("http://102.16.234.114:11234/api/terminals",{method:"POST",headers:{Cookie:cookie,"X-XSRFToken":xsrf}});
 const {name}=await r.json();
 const ws=new WebSocket("ws://102.16.234.114:11234/terminals/websocket/"+name,{headers:{Cookie:cookie}});
 const state={buf:""};
 ws.on("open",()=>setTimeout(()=>ws.send(JSON.stringify(["stdin","echo hi; echo ZZM$?\n"])),350));
 ws.on("message",d=>{
   const msgs=JSON.parse(d.toString());
   for(const m of msgs){
     console.error("kind",JSON.stringify(m[0]),"type",typeof m[1],"len",(m[1]&&m[1].length)||0);
     if(m[0]==="stdout") state.buf+=m[1];
   }
   console.error("state.buf len",state.buf.length, JSON.stringify(state.buf.slice(0,60)));
 });
 setTimeout(()=>{console.log("FINAL",JSON.stringify(state.buf.replace(/\r/g,"")));process.exit(0);},4000);
})();
