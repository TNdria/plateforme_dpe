const fs=require("fs");const WebSocket=require("ws");
const raw=fs.readFileSync("/tmp/cj.txt","utf8").split("\n").filter(l=>l&&(!l.startsWith("#")||l.startsWith("#HttpOnly_"))).map(l=>l.replace(/^#HttpOnly_/,"").split("\t"));
const cookie=raw.map(p=>p[5]+"="+p[6]).join("; ");
const paths=process.argv.slice(2);
(async()=>{
for (const p of paths){
  await new Promise((resolve)=>{
    const ws=new WebSocket("ws://102.16.234.114:11234"+p,{headers:{Cookie:cookie}});
    const t=setTimeout(()=>{console.log("TIMEOUT",p);ws.terminate();resolve();},5000);
    ws.on("open",()=>{clearTimeout(t);console.log("OPEN",p);ws.close();resolve();});
    ws.on("unexpected-response",(req,res)=>{clearTimeout(t);console.log("HTTP",res.statusCode,p);ws.terminate();resolve();});
    ws.on("error",e=>{clearTimeout(t);console.log("ERR",p,e.message);resolve();});
  });
}
process.exit(0);
})();
