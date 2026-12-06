import catalog from "./catalog.json";
import {rustLanguage} from "@codemirror/lang-rust";
import {snippetCompletion} from "@codemirror/autocomplete";
const prelude=new Set("Clone Copy Default Eq Ord PartialEq PartialOrd ToString ToOwned Into TryInto AsRef AsMut Borrowed Iterator IntoIterator Extend Drop Fn FnMut FnOnce".split(" "));
export function literalType(prefix){
 // Require a whole numeric token: a variable named v100i16 has no literal suffix.
 const m=prefix.match(/(?:^|[^\w.])(?:\(\s*)*-?(?:0[xX][\da-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d[\d_]*)?)_?([iu](?:8|16|32|64|128|size)|f(?:32|64))\s*\)*$/);
 if(!m)return null;
 // A closing parenthesis may be a function call returning a different type.
 const head=prefix.slice(0,m.index+1);
 if(m[0].includes(")") && /[\w)\]]\s*\($/.test(head))return null;
 const withoutParens=prefix.trimEnd().replace(/\)+$/,"");
 if(prefix.trimEnd().endsWith(")")&&/[\w)\]]\s*\(\s*[-\d]/.test(prefix.slice(Math.max(0,withoutParens.lastIndexOf("(")-24))))return null;
 return m[1];
}
export function listMembers(raw,source){
 const ty=raw.replace(/^(&(?:mut )?\s*)+/,"");
 const type=ty.startsWith("[")?"slice":ty.split("<")[0].split("::").pop();
 const imports=[...source.matchAll(/\buse\s+([^;]+);/g)].map(m=>m[1]);
 const rows=new Map();
 const groups=type==="Vec"?["slice","Vec"]:type==="String"?["str","String"]:[type];
 for(const group of groups)for(const [name,sig,trait,hasArgs] of catalog[group]??[]){
   if(trait&&!prelude.has(trait)&&!imports.some(i=>i.match(new RegExp("\\b"+trait+"\\b"))))continue;
   if(rows.has(name)&&trait)continue;
   rows.set(name,snippetCompletion(name+(hasArgs?"(${})":"()${}"),{label:name,type:"method",detail:trait||group,info:sig}));
 }
 const tree=rustLanguage.parser.parse(source);
 tree.iterate({enter(n){
  if(n.name!=="ImplItem"&&n.name!=="StructItem")return;
  const text=node=>node?source.slice(node.from,node.to):"";
  if(text(n.node.getChild("TypeIdentifier"))!==type)return;
  const methods=n.node.getChild("DeclarationList")?.getChildren("FunctionItem")??[];
  for(const fn of methods){
    const params=fn.getChild("ParamList");if(!params?.getChild("SelfParameter"))continue;
    const name=text(fn.getChild("BoundIdentifier"));
    rows.set(name,snippetCompletion(name+(params.getChild("Parameter")?"(${})":"()${}"),{label:name,type:"method",detail:type,info:source.slice(fn.from,fn.getChild("Block")?.from??params.to)}));
  }
  for(const field of n.node.getChild("FieldDeclarationList")?.getChildren("FieldDeclaration")??[]){
    const name=text(field.getChild("FieldIdentifier"));rows.set(name,{label:name,type:"property",detail:text(field)});
  }
 }});
 return [...rows.values()];
}
