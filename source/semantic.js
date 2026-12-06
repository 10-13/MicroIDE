import {snippetCompletion} from "@codemirror/autocomplete";
let worker, counter=0, pending=new Map(), ready=false, snapshot;
function call(which,...args){
 return new Promise((resolve,reject)=>{
   const id=++counter;pending.set(id,{resolve,reject});worker.postMessage({id,which,args});
 });
}
export async function initialize(source,status){
 if(!window.crossOriginIsolated){status("Базовые подсказки · для rust-analyzer требуется изоляция страницы");return}
 status("Загрузка rust-analyzer…");
 function failed(error){ready=false;worker?.terminate();for(const p of pending.values())p.reject(error);pending.clear();status("rust-analyzer недоступен · базовые подсказки")}
 try{
   let response=await fetch("./analyzer/std.json.gz");if(!response.ok)throw Error(response.status);
   const libraries=await new Response(response.body.pipeThrough(new DecompressionStream("gzip"))).json();
   worker=new Worker("./analyzer/worker.js");
   await new Promise((resolve,reject)=>{
     worker.onerror=e=>{const err=Error(e.message);reject(err);failed(err)};
     worker.onmessage=({data})=>{if(data.id==="ra-worker-ready"){resolve();return}const p=pending.get(data.id);if(p){pending.delete(data.id);p.resolve(data.result)}};
   });
   snapshot=source();await call("init",snapshot,...libraries);ready=true;status("rust-analyzer готов");
 }catch(e){failed(e)}
}
export function isReady(){return ready}
export async function complete(ctx){
 const source=ctx.state.doc.toString(), pos=ctx.pos, line=ctx.state.doc.lineAt(pos);
 const prefix=ctx.matchBefore(/[\p{L}\p{N}_]*$/u);
 if(!ctx.explicit&&!prefix?.text&&!/[.:]$/.test(line.text.slice(0,pos-line.from)))return null;
 try{
   // Message order preserves update/completions pairs while typing rapidly.
   if(source!==snapshot){snapshot=source;call("update",source).catch(()=>{})}
   const byteColumn=new TextEncoder().encode(source.slice(line.from,pos)).length+1;
   const entries=await call("completions",line.number,byteColumn);
   if(ctx.aborted||!entries?.length)return null;
   const options=entries.filter(e=>!e.additionalTextEdits?.length).map(e=>{
     const label=e.label.replace(/\((?:…|\.\.\.)?\)$/,"");
     const info=typeof e.documentation==="string"?e.documentation:e.documentation?.value;
     let template=(e.insertText||label).replace(/\$\{\d+:([^}]*)\}/g,"\${$1}").replace(/\$0/g,"\${}");
     const item={label,detail:e.detail,info:info||e.detail,type:["method","function","constructor","property","variable","class","interface"][e.kind]||"text"};
     return snippetCompletion(template,item);
   });
   return {from:prefix?.from??pos,options,validFor:/^[\p{L}\p{N}_]*$/u};
 }catch{return null}
}
