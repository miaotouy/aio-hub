// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type {
  ManualOperation,
  ManualOperationMap,
} from "../../src/shared/manual/types";
import { manualLocationHref } from "../../src/shared/manual/types";

export interface CompiledOperation extends Omit<
  ManualOperation,
  "children" | "condition"
> {
  parent?: string;
  children: string[];
  breadcrumb: string[];
  entryPath: string[];
  conditions: string[];
  workspace: string;
}

/** Expand inherited context so retrieval of a leaf retains its navigation and save contract. */
export function compileOperationMap(
  toolId: string,
  title: string,
  appVersion: string,
  map: ManualOperationMap
) {
  const nodes: CompiledOperation[] = [];
  const ids = new Set<string>();
  function visit(operation: ManualOperation, ancestors: CompiledOperation[]) {
    if (!/^[a-z0-9][a-z0-9.-]*$/.test(operation.id) || ids.has(operation.id))
      throw new Error(`操作标识无效或重复：${toolId}/${operation.id}`);
    ids.add(operation.id);
    const { children = [], condition, ...data } = operation;
    const parent = ancestors.at(-1);
    const node: CompiledOperation = {
      ...data,
      parent: parent?.id,
      children: children.map((child) => child.id),
      breadcrumb: [...(parent?.breadcrumb ?? []), operation.label],
      entryPath: [...(parent?.entryPath ?? []), operation.entry],
      conditions: [
        ...(parent?.conditions ?? []),
        ...(condition ? [condition] : []),
      ],
      workspace: ancestors[0]?.id ?? operation.id,
      sources: operation.sources ?? parent?.sources,
      persistence: operation.persistence ?? parent?.persistence,
      location: operation.location ?? parent?.location,
    };
    nodes.push(node);
    for (const child of children) visit(child, [...ancestors, node]);
  }
  map.operations.forEach((operation) => visit(operation, []));
  const workflowIds = new Set<string>();
  for (const workflow of map.workflows) {
    if (
      !/^[a-z0-9][a-z0-9.-]*$/.test(workflow.id) ||
      workflowIds.has(workflow.id)
    )
      throw new Error(`操作流程标识无效或重复：${workflow.id}`);
    workflowIds.add(workflow.id);
    for (const step of workflow.steps)
      if (!ids.has(step.operation))
        throw new Error(
          `操作流程 ${workflow.id} 引用了未知操作 ${step.operation}`
        );
  }
  return {
    schemaVersion: 1,
    toolId,
    title,
    appVersion,
    summary: map.summary,
    roots: map.operations.map(({ id }) => id),
    stats: {
      nodes: nodes.length,
      actions: nodes.filter(({ kind }) => kind === "action").length,
      dialogs: nodes.filter(({ kind }) => kind === "dialog").length,
      inputs: nodes.reduce((sum, node) => sum + (node.inputs?.length ?? 0), 0),
      workflows: map.workflows.length,
    },
    nodes,
    workflows: map.workflows,
  };
}

export type CompiledOperationMap = ReturnType<typeof compileOperationMap>;
const kindNames = {
  workspace: "工作区",
  group: "操作组",
  dialog: "弹窗",
  action: "操作",
};
const escapeHtml = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const mdText = (value: string) => escapeHtml(value).replaceAll("\n", " ");

export function operationMapMarkdown(map: CompiledOperationMap) {
  const lines = [
    `# ${map.title} · 完整操作 Map`,
    "",
    `应用版本：${map.appVersion}`,
    "",
    map.summary,
    "",
    "## 任务流程",
    "",
  ];
  const nodes = new Map(map.nodes.map((node) => [node.id, node]));
  for (const workflow of map.workflows) {
    lines.push(`### ${mdText(workflow.label)}`, "", mdText(workflow.goal), "");
    workflow.steps.forEach((step, index) =>
      lines.push(
        `${index + 1}. [${mdText(nodes.get(step.operation)!.label)}](#${step.operation})：${mdText(step.instruction)}`
      )
    );
    lines.push("");
  }
  lines.push("## 操作目录", "");
  for (const node of map.nodes) {
    lines.push(
      `<a id="${node.id}"></a>`,
      "",
      `### ${node.breadcrumb.map(mdText).join(" → ")}`,
      "",
      `操作标识：\`${node.id}\` · ${kindNames[node.kind]}`,
      "",
      `入口路径：${node.entryPath.map(mdText).join(" → ")}`,
      ""
    );
    if (node.location)
      lines.push(`所在页面：\`${manualLocationHref(node.location)}\``, "");
    if (node.conditions.length)
      lines.push(`使用条件：${node.conditions.map(mdText).join("；")}`, "");
    if (node.result) lines.push(`操作结果：${mdText(node.result)}`, "");
    if (node.persistence)
      lines.push(`保存 / 生效：${mdText(node.persistence)}`, "");
    if (node.confirmation)
      lines.push(`确认方式：${mdText(node.confirmation)}`, "");
    if (node.inputs?.length) {
      lines.push("输入项：", "");
      for (const input of node.inputs)
        lines.push(
          `- **${mdText(input.label)}**${input.description ? `：${mdText(input.description)}` : ""}${input.condition ? `；条件：${mdText(input.condition)}` : ""}${input.options ? `；可选：${input.options.map(mdText).join(" / ")}` : ""}${input.range ? `；范围：${mdText(input.range)}` : ""}`
        );
      lines.push("");
    }
    if (node.children.length)
      lines.push(
        `下级操作：${node.children.map((id) => `[${mdText(nodes.get(id)!.label)}](#${id})`).join("、")}`,
        ""
      );
    lines.push(
      `源码：${(node.sources ?? []).map((source) => `\`${source}\``).join("、")}`,
      ""
    );
  }
  return lines.join("\n");
}

/** Self-contained, offline HTML. The preview only browses documentation. */
export function operationMapHtml(map: CompiledOperationMap) {
  const data = JSON.stringify(map)
    .replaceAll("<", "\\u003c")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
  return `<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(map.title)} · 操作 Map</title>
<style>
:root{color-scheme:light;--ink:#202b2b;--muted:#63716f;--line:#d8e0db;--paper:#f6f7f2;--panel:#fff;--accent:#17614d;--soft:#e7f0e7;font-family:system-ui,"Microsoft YaHei",sans-serif;color:var(--ink);background:var(--paper)}
*{box-sizing:border-box}body{margin:0}button,input,select{font:inherit}button{cursor:pointer}button:focus-visible,a:focus-visible,summary:focus-visible{outline:3px solid #379d7d;outline-offset:3px}header{padding:26px 34px 22px;border-bottom:1px solid var(--line);background:var(--panel)}.eyebrow{font-size:12px;letter-spacing:.12em;color:var(--accent);font-weight:700}h1{font-size:28px;margin:9px 0}header p{font-size:14px;color:var(--muted);margin:0;line-height:1.7}.stats{display:flex;gap:24px;margin-top:18px;font-size:13px;color:var(--muted)}.stats b{font-size:20px;color:var(--ink);margin-right:5px}.layout{display:grid;grid-template-columns:230px minmax(280px,1fr) minmax(360px,1.12fr);max-width:1800px;margin:auto;min-height:calc(100vh - 190px)}aside{padding:24px 18px;border-right:1px solid var(--line)}.section-label{font-size:12px;font-weight:700;color:var(--muted);margin:0 0 12px}.tab,.recipe{display:block;width:100%;border:0;text-align:left;padding:12px;border-radius:6px;background:transparent;color:var(--ink);line-height:1.5;margin:3px 0}.tab.active,.recipe.active{background:var(--soft);color:var(--accent);font-weight:650}.tab small{float:right;color:var(--muted)}.recipes{border-top:1px solid var(--line);padding-top:22px;margin-top:24px}.recipe{font-size:13px;padding:9px 12px}.tree-panel{padding:24px;border-right:1px solid var(--line);min-width:0}.toolbar{display:flex;gap:8px;margin-bottom:15px}.toolbar input{min-width:0;width:100%;border:1px solid var(--line);border-radius:6px;padding:10px;background:white}.toolbar button{border:1px solid var(--line);background:white;border-radius:6px;padding:8px;white-space:nowrap;font-size:12px}.tree-title{display:flex;justify-content:space-between;align-items:center;margin-bottom:14px}.tree-title h2{font-size:18px;margin:0}.tree-title span{font-size:12px;color:var(--muted)}.scroll{max-height:calc(100vh - 310px);overflow:auto;padding:2px 5px 30px 0}details{margin:3px 0}summary{list-style:none;cursor:pointer;display:flex;align-items:center;gap:7px;border-radius:5px;padding:9px 8px;font-size:14px}summary::-webkit-details-marker{display:none}summary:before{content:'›';font-size:17px;color:var(--muted);width:11px;flex-shrink:0}details[open]>summary:before{transform:rotate(90deg)}.badge{font-size:10px;border:1px solid var(--line);padding:1px 4px;border-radius:3px;color:var(--muted);margin-left:auto;white-space:nowrap}.branch{margin-left:14px;border-left:1px solid var(--line);padding-left:9px}.leaf{display:flex;align-items:center;gap:6px;width:100%;text-align:left;border:0;background:transparent;padding:9px 8px;font-size:13px;border-radius:5px;color:var(--ink)}.leaf:before{content:'·';color:#95aba2;width:11px;flex-shrink:0}summary:hover,.leaf:hover{background:#edf1eb}.selected{background:var(--soft)!important;color:var(--accent)}.detail{padding:28px 30px;background:var(--panel);min-width:0}.crumb{font-size:12px;color:var(--muted);line-height:1.8}.detail h2{font-size:23px;line-height:1.5;margin:14px 0}.detail h3{font-size:13px;color:var(--accent);margin:24px 0 8px}.detail p,.detail li{font-size:14px;line-height:1.85;margin-top:0}.detail ul,.detail ol{padding-left:22px}.detail code{font-size:12px;word-break:break-all;color:var(--muted)}.contract{padding:14px 16px;border-left:3px solid var(--accent);background:#f0f5ed;margin:20px 0}.contract p{margin:0}.input{border-top:1px solid var(--line);padding:11px 0}.input strong{font-size:13px}.input p{color:var(--muted);font-size:13px;margin:4px 0 0}.step{display:block;width:100%;text-align:left;border:1px solid var(--line);background:var(--paper);border-radius:6px;padding:12px;margin:9px 0;line-height:1.7;color:var(--ink)}.step small{display:block;color:var(--muted)}.source{border-top:1px solid var(--line);margin-top:24px;padding-top:10px}.empty{font-size:13px;color:var(--muted);padding:20px 5px}.footer{font-size:12px;color:var(--muted);margin-top:22px;line-height:1.7}.links{display:flex;gap:15px;margin-top:12px}.links a{color:var(--accent);font-size:12px}mark{background:#f6e6b4;color:inherit} @media(max-width:1000px){.layout{grid-template-columns:190px 1fr}.detail{grid-column:1/-1;border-top:1px solid var(--line)}.scroll{max-height:55vh}}@media(max-width:620px){header{padding:20px}.layout{display:block}aside{border-bottom:1px solid var(--line)}.recipes{display:none}.tab{display:inline-block;width:auto}.tab small{margin-left:12px}.stats{gap:13px;flex-wrap:wrap}.tree-panel,.detail{padding:20px}}
</style>
<header><div class="eyebrow">AIO HUB / 操作手册编译样例</div><h1>${escapeHtml(map.title)} · 操作 Map</h1><p>从页面入口走到具体操作，查阅使用条件、输入项和保存方式。</p><div class="stats"><span><b>${map.roots.length}</b>工作区</span><span><b>${map.stats.actions}</b>操作</span><span><b>${map.stats.dialogs}</b>弹窗入口</span><span><b>${map.stats.inputs}</b>输入项</span><span><b>${map.stats.workflows}</b>任务流程</span></div></header>
<main class="layout"><aside><p class="section-label">工作区</p><nav id="tabs" aria-label="工作区"></nav><div class="recipes"><p class="section-label">按任务走一遍</p><div id="recipes"></div></div><div class="footer">应用版本 ${escapeHtml(map.appVersion)}<br>内容随源码声明编译。<div class="links"><a href="${map.toolId}.json">JSON</a><a href="${map.toolId}.md">Markdown</a></div></div></aside><section class="tree-panel"><div class="toolbar"><input id="search" type="search" aria-label="搜索操作" placeholder="搜索操作、字段、条件…"><button id="expand">展开全部</button></div><div class="tree-title"><h2 id="tree-title"></h2><span id="count"></span></div><div class="scroll" id="tree"></div></section><article class="detail" id="detail" aria-live="polite"></article></main>
<script type="application/json" id="map-data">${data}</script>
<script>
const map=JSON.parse(document.getElementById('map-data').textContent),byId=new Map(map.nodes.map(n=>[n.id,n]));
const $=id=>document.getElementById(id),esc=v=>String(v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const kinds={workspace:'工作区',group:'操作组',dialog:'弹窗',action:'操作'};
let workspace=map.roots[0],selected=workspace,query='',expanded=false,recipe=null;
const openIds=new Set(map.nodes.filter(n=>n.entryPath.length<3).map(n=>n.id));
const searchable=n=>JSON.stringify([n.breadcrumb,n.entry,n.result,n.conditions,n.inputs,n.persistence]).toLowerCase();
function renderTabs(){ $('tabs').innerHTML=map.roots.map(id=>'<button class="tab '+(id===workspace?'active':'')+'" data-workspace="'+esc(id)+'">'+esc(byId.get(id).label)+'<small>'+map.nodes.filter(n=>n.workspace===id&&n.kind==='action').length+'</small></button>').join('');$('recipes').innerHTML=map.workflows.map(w=>'<button class="recipe '+(recipe===w.id?'active':'')+'" data-recipe="'+esc(w.id)+'">'+esc(w.label)+'</button>').join(''); }
function renderTree(){
 const hits=new Set(map.nodes.filter(n=>n.workspace===workspace&&(!query||searchable(n).includes(query))).map(n=>n.id));
 const visible=new Set(hits);for(const id of hits){let p=byId.get(id).parent;while(p){visible.add(p);p=byId.get(p).parent;}}
 function row(id){if(!visible.has(id))return '';const n=byId.get(id),children=n.children.filter(id=>visible.has(id)),active=selected===id?' selected':'';
 if(!children.length)return '<button class="leaf'+active+'" data-node="'+esc(id)+'">'+esc(n.label)+(n.kind==='dialog'?'<span class="badge">弹窗</span>':'')+'</button>';
 return '<details '+(query||openIds.has(id)?'open':'')+'><summary data-node="'+esc(id)+'" class="'+active+'">'+esc(n.label)+'<span class="badge">'+kinds[n.kind]+'</span></summary><div class="branch">'+children.map(row).join('')+'</div></details>';}
 $('tree-title').textContent=byId.get(workspace).label;$('count').textContent=query?hits.size+' 个匹配节点':map.nodes.filter(n=>n.workspace===workspace&&n.kind==='action').length+' 个操作';
 $('tree').innerHTML=hits.size?byId.get(workspace).children.map(row).join(''):'<p class="empty">此工作区没有匹配结果，试试其他工作区或关键词。</p>';
}
function block(title,values){return values&&values.length?'<h3>'+title+'</h3><ul>'+values.map(v=>'<li>'+esc(v)+'</li>').join('')+'</ul>':'';}
function showNode(id,updateHash=true,reveal=true){const n=byId.get(id);if(!n)return;if(workspace!==n.workspace){query='';$('search').value='';}selected=id;workspace=n.workspace;recipe=null;if(reveal){let p=n.parent;while(p){openIds.add(p);p=byId.get(p).parent;}}if(updateHash)history.replaceState(null,'','#'+id);renderTabs();renderTree();
 $('detail').innerHTML='<div class="crumb">'+n.breadcrumb.map(esc).join(' / ')+'</div><h2>'+esc(n.label)+'</h2><span class="badge">'+kinds[n.kind]+'</span>'+block('怎么进入',n.entryPath)+block('使用条件',n.conditions)+(n.result?'<h3>完成后</h3><p>'+esc(n.result)+'</p>':'')+(n.persistence?'<div class="contract"><h3 style="margin:0 0 5px">保存与生效</h3><p>'+esc(n.persistence)+'</p></div>':'')+block('确认方式',n.confirmation?[n.confirmation]:[])+(n.inputs?.length?'<h3>可填写的内容</h3>'+n.inputs.map(i=>'<div class="input"><strong>'+esc(i.label)+'</strong><p>'+[i.description,i.condition?'条件：'+i.condition:'',i.options?'可选：'+i.options.join(' / '):'',i.range?'范围：'+i.range:''].filter(Boolean).map(esc).join('<br>')+'</p></div>').join(''):'')+(n.children.length?'<h3>继续查看</h3>'+n.children.map(child=>'<button class="step" data-node="'+esc(child)+'">'+esc(byId.get(child).label)+'</button>').join(''):'')+(n.location?'<h3>所在页面</h3><code>'+esc(n.location.path+'?'+new URLSearchParams(n.location.query||{}))+'</code>':'')+'<details class="source"><summary>查阅源码与操作标识</summary><code>'+esc(n.id)+'</code>'+ (n.sources||[]).map(s=>'<p><code>'+esc(s)+'</code></p>').join('')+'</details>';
}
function showRecipe(id){const w=map.workflows.find(w=>w.id===id);recipe=id;renderTabs();$('detail').innerHTML='<div class="crumb">任务流程</div><h2>'+esc(w.label)+'</h2><p>'+esc(w.goal)+'</p>'+w.steps.map((s,i)=>'<button class="step" data-node="'+esc(s.operation)+'">'+(i+1)+'. '+esc(byId.get(s.operation).label)+'<small>'+esc(s.instruction)+'</small></button>').join('')+'<p class="footer">点击步骤，查看入口路径、条件与保存方式。</p>';}
document.addEventListener('click',e=>{const el=e.target.closest('[data-node],[data-workspace],[data-recipe]');if(!el)return;if(el.dataset.workspace){query='';$('search').value='';showNode(el.dataset.workspace);}else if(el.dataset.recipe){showRecipe(el.dataset.recipe);}else{const scroll=$('tree').scrollTop;const isSummary=el.tagName==='SUMMARY';if(isSummary){e.preventDefault();if(el.parentElement.open)openIds.delete(el.dataset.node);else openIds.add(el.dataset.node);}showNode(el.dataset.node,true,!isSummary);$('tree').scrollTop=scroll;}});
$('search').addEventListener('input',e=>{query=e.target.value.trim().toLowerCase();renderTree();});$('expand').addEventListener('click',()=>{expanded=!expanded;for(const n of map.nodes.filter(n=>n.workspace===workspace)){if(expanded)openIds.add(n.id);else openIds.delete(n.id);}$('expand').textContent=expanded?'折叠分组':'展开全部';renderTree();});
showNode(byId.has(location.hash.slice(1))?location.hash.slice(1):workspace,false);
</script></html>`;
}
