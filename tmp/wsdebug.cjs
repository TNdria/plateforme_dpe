const fs=require("fs");const WebSocket=require("ws");
const raw=fs.readFileSync("/tmp/cj.txt","utf8").split("\n").filter(l=>l&&(!l.startsWith("#")||l.startsWith("#HttpOnly_"))).map(l=>l.replace(/^#HttpOnly_/,"").split("\t"));
const cookie=raw.map(p=>p[5]+"="+p[6]).join("; ");
(async()=>{
 const r=await fetch("http://102.16.234.114:11234/api/terminals",{method:"POST",headers:{Cookie:cookie,"X-XSRFToken":decodeURIComponent((cookie.match(/_xsrf=([^;]+)/)||[])[1]||"")}});
 const {name}=await r.json(); console.log("terminal",name);
 const ws=new WebSocket("ws://102.16.234.114:11234/terminals/websocket/"+name,{headers:{Cookie:cookie}});
 ws.on("open",()=>{
   console.log("open");
   ws.send(JSON.stringify(["stdin","echo HELLO-MARKER\n"]));
   setTimeout(()=>{ws.send(JSON.stringify(["stdin","whoami\n"]));},1500);
   setTimeout(()=>{ws.close();process.exit(0);},6000);
 });
 ws.on("message",d=>console.log("MSG:",JSON.stringify(d.toString()).slice(0,300)));
 ws.on("close",(c,r)=>console.log("close",c,r.toString()));
 ws.on("error",e=>console.log("err",e.message));
})();
