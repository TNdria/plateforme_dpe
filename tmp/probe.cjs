const fs=require("fs");const WebSocket=require("ws");
const cookie=fs.readFileSync("/tmp/cj.txt","utf8").split("\n").filter(l=>l&&(!l.startsWith("#")||l.startsWith("#HttpOnly_"))).map(l=>l.replace(/^#HttpOnly_/,"").split("\t")).filter(p=>p.length>=7).map(p=>p[5]+"="+p[6]).join("; ");
const xsrf=decodeURIComponent((cookie.match(/_xsrf=([^;]+)/)||[])[1]||"");
const M="ZZMARKZZ";
(async()=>{
 const r=await fetch("http://102.16.234.114:11234/api/terminals",{method:"POST",headers:{Cookie:cookie,"X-XSRFToken":xsrf}});
 const {name}=await r.json(); console.log("term",name);
 const ws=new WebSocket("ws://102.16.234.114:11234/terminals/websocket/"+name,{headers:{Cookie:cookie}});
 let buf="";
 ws.on("open",()=>setTimeout(()=>ws.send(JSON.stringify(["stdin","echo hi; echo "+M+"$?\n"])),400));
 ws.on("message",d=>{let ms;try{ms=JSON.parse(d.toString())}catch{return} for(const m of ms){if(m[0]==="stdout")buf+=m[1];}});
 setTimeout(()=>{
   const s=buf.replace(/\r/g,"");
   console.log("found:", s.lastIndexOf(M));
   console.log("JSON:", JSON.stringify(s));
   process.exit(0);
 },5000);
})();
