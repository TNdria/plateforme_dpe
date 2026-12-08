const fs=require("fs");const WebSocket=require("ws");
const cookie=fs.readFileSync("/tmp/cj.txt","utf8").split("\n").filter(l=>l&&(!l.startsWith("#")||l.startsWith("#HttpOnly_"))).map(l=>l.replace(/^#HttpOnly_/,"").split("\t")).filter(p=>p.length>=7).map(p=>p[5]+"="+p[6]).join("; ");
const xsrf=decodeURIComponent((cookie.match(/_xsrf=([^;]+)/)||[])[1]||"");
(async()=>{
 const r=await fetch("http://102.16.234.114:11234/api/terminals",{method:"POST",headers:{Cookie:cookie,"X-XSRFToken":xsrf}});
 const {name}=await r.json();
 const ws=new WebSocket("ws://102.16.234.114:11234/terminals/websocket/"+name,{headers:{Cookie:cookie}});
 let buf="";
 ws.on("open",()=>ws.send(JSON.stringify(["stdin","echo hi\n"])));
 ws.on("message",d=>{
   const first=JSON.parse(d.toString());
   let msgs=first; if(typeof msgs==="string") msgs=JSON.parse(msgs);
   console.error("arr?",Array.isArray(msgs),"len",msgs.length,"first type",typeof msgs[0],"first",JSON.stringify(msgs[0]).slice(0,40));
   for(const m of msgs){ if(m[0]==="stdout"&&typeof m[1]==="string"){ const before=buf.length; buf=buf+m[1]; console.error("append",before,"->",buf.length,"chunk",m[1].length);} }
   console.error("buflen",buf.length);
 });
 setTimeout(()=>{console.log(JSON.stringify(buf));process.exit(0);},3000);
})();
