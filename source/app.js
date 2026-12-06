import {basicSetup} from "codemirror";
import {EditorView,keymap} from "@codemirror/view";
import {Prec} from "@codemirror/state";
import {rust,rustLanguage} from "@codemirror/lang-rust";
import {syntaxTree} from "@codemirror/language";
import {initialize,isReady,complete} from "./semantic.js";
import {literalType,listMembers} from "./members.js";
import {autocompletion,snippetCompletion} from "@codemirror/autocomplete";
import {setDiagnostics} from "@codemirror/lint";
const $=id=>document.getElementById(id);
const example=`pub fn steering(input: f64, limit: f64) -> f64 {
    let angle = input * limit;
    angle.clamp(-1.0, 1.0)
}
`;
const snippets=[
 snippetCompletion("fn ${name}(${x}: f64) -> f64 {\n\t${x}\n}",{label:"fn",detail:"функция",type:"keyword"}),
 snippetCompletion("let ${name} = ${value};",{label:"let",detail:"переменная",type:"keyword"})
];
function suggestions(context){
 if(isReady())return complete(context);
 const before=context.state.doc.sliceString(0,context.pos);
 const dot=before.match(/\.([a-zA-Z_0-9]*)$/);
 if(dot){const type=literalType(before.slice(0,dot.index));return type?{from:dot.index+1,options:listMembers(type,before),validFor:/^\w*$/}:null}
 const word=context.matchBefore(/[A-Za-z_][A-Za-z_0-9]*$/);
 if(!word&&!context.explicit)return null;
 const tree=syntaxTree(context.state), pos=context.pos, doc=context.state.doc;
 let current=tree.resolveInner(pos,-1), scope=new Set();
 while(current){if(/Comment|String/.test(current.name))return null; scope.add(current.from+":"+current.to);current=current.parent}
 const result=new Map();
 tree.iterate({enter(node){
   if(node.name==="FunctionItem"){
     const id=node.node.getChild("BoundIdentifier"), params=node.node.getChild("ParamList");
     if(id&&params){const label=doc.sliceString(id.from,id.to);
       const sig=doc.sliceString(params.from,node.node.getChild("Block")?.from??params.to).trim();
       result.set(label,{label,detail:sig,type:"function"});}
   }
   if(node.name!=="BoundIdentifier"||node.from>=pos)return;
   const parent=node.node.parent;
   if(!["LetDeclaration","Parameter"].includes(parent?.name))return;
   let outer=parent;while(outer&&!["Block","FunctionItem"].includes(outer.name))outer=outer.parent;
   if(!outer||!scope.has(outer.from+":"+outer.to))return;
   const label=doc.sliceString(node.from,node.to);
   result.set(label,{label,type:"variable",detail:parent.getChild("TypeIdentifier")?doc.sliceString(parent.getChild("TypeIdentifier").from,parent.getChild("TypeIdentifier").to):"переменная"});
 }});
 for(const label of ["f64","f32","i32","u32","bool","if","else","match","return","pub","true","false"])if(!result.has(label))result.set(label,{label,type:"keyword"});
 return {from:word?.from??pos,options:[...result.values(),...snippets],validFor:/^\w*$/};
}
let revision=0, job=null, worker=null, timer, saved;
try{saved=localStorage.getItem("mini-rust.lib.rs.v1")}catch{}
const editor=new EditorView({doc:saved??example,parent:$("source"),extensions:[basicSetup,rust(),autocompletion({override:[suggestions],maxRenderedOptions:150}),EditorView.contentAttributes.of({"aria-label":"Код Rust",spellcheck:"false"}),Prec.high(keymap.of([{key:"Mod-Enter",run(){validate();return true}}])),EditorView.updateListener.of(update=>{
 if(!update.docChanged)return;
 revision++;
 try{localStorage.setItem("mini-rust.lib.rs.v1",update.state.doc.toString())}catch{}
 $("status").textContent="Есть изменения";$("messages").replaceChildren();
 if(!job)$("check").disabled=false;
 queueMicrotask(()=>{if(!job)editor.dispatch(setDiagnostics(editor.state,[]))});
})]});
function reset(){clearTimeout(timer);job=null;$("check").disabled=false;$("cancel").hidden=true}
function fail(message){compilerReady=false;$("engineState").textContent="Компилятор остановлен";worker?.terminate();worker=null;reset();$("status").textContent="Проверка прервана";$("messages").textContent=message}
function watchdog(ms){clearTimeout(timer);timer=setTimeout(()=>fail("Истекло время ожидания. Можно проверить ещё раз."),ms)}
function results(data){
 const fresh=job&&job.rev===revision;reset();
 if(!fresh){$("status").textContent="Есть изменения · повторите проверку";return}
 let marks=[], shown=0;
 for(const line of data.stderr.split("\n")){
   let d;try{d=JSON.parse(line)}catch{continue}
   if(!["error","warning"].includes(d.level))continue;
   const span=d.spans?.find(s=>s.is_primary&&s.file_name==="main.rs");if(!span)continue;
   const point=(n,col)=>{let ln=editor.state.doc.line(Math.min(n,editor.state.doc.lines));return ln.from+[...ln.text].slice(0,col-1).join("").length};
   const from=point(span.line_start,span.column_start),to=point(span.line_end,span.column_end);
   const msg=(d.code?.code?d.code.code+" · ":"")+d.message+(span.label?" · "+span.label:"");
   marks.push({from,to,severity:d.level,message:msg});
   const link=document.createElement("button");link.className="diag";link.textContent=span.line_start+":"+span.column_start+"  "+msg;
   link.onclick=()=>{editor.dispatch({selection:{anchor:from,head:to},scrollIntoView:true});editor.focus()};
   $("messages").append(link);shown++;
 }
 editor.dispatch(setDiagnostics(editor.state,marks));
 $("status").textContent=data.exitCode===0?(shown?"Проверено · есть предупреждения":"Проверено · ошибок нет"):"Обнаружены ошибки";
 if(data.exitCode!==0&&!shown)$("messages").textContent=data.trap||data.stderr||"Компилятор завершился с ошибкой.";
}
let compilerReady=false;
function runJob(){
 $("status").textContent="Проверка…";watchdog(45000);
 worker.postMessage({type:"run",id:job.rev,code:job.code});
}
function preload(){
 if(worker)return;
 try{
   const url=URL.createObjectURL(new Blob([$("runtime").textContent],{type:"text/javascript"}));worker=new Worker(url);URL.revokeObjectURL(url);
   compilerReady=false;watchdog(150000);
   worker.onerror=e=>fail(e.message||"Не удалось запустить WASM.");
   worker.onmessage=({data})=>{
     if(data.type==="progress"){watchdog(150000);$("engineState").textContent="Компилятор · "+data.loaded+"/"+data.total}
     if(data.type==="ready"){compilerReady=true;clearTimeout(timer);$("engineState").textContent="Компилятор готов";if(job)runJob()}
     if(data.type==="result")results(data);
     if(data.type==="error"||data.type==="run-error")fail(data.message);
   };
   const baseUrl=document.querySelector('meta[name=engine]').content;
   worker.postMessage({type:"init",toolchain:{baseUrl:new URL(baseUrl,location.href).href}});
 }catch(e){fail(e.message)}
}
function validate(){
 if(job)return;job={rev:revision,code:editor.state.doc.toString()};$("check").disabled=true;$("cancel").hidden=false;$("messages").replaceChildren();
 editor.dispatch(setDiagnostics(editor.state,[]));
 if(compilerReady&&worker)runJob();else{$("status").textContent="Ожидание компилятора…";preload()}
}
$("check").onclick=validate;$("cancel").onclick=()=>fail("Проверка отменена.");
requestAnimationFrame(()=>requestAnimationFrame(()=>{
 preload();
 if(document.querySelector('meta[name=semantic]')) initialize(()=>editor.state.doc.toString(),msg=>{$("analysisState").textContent=msg});
}));
