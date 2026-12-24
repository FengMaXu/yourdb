import { PALETTE, THEME, type ChartRendererVersions, type DashboardDatasets, type SemanticsCheck } from "@data-agent/charts";
import type { DashboardSpec } from "@data-agent/contracts";

/**
 * Standalone dashboards (ADR-0008 step 4, ADR-0010). A pure function of a
 * validated spec and the datasets its views read: it neither resolves data
 * nor checks delivery eligibility, which the Runtime tool does first. The page
 * embeds the spec and rows, not ECharts options, and compiles each chart in the
 * browser with the inlined @data-agent/charts bundle.
 *
 * The page shows readers the data: tiles, their data notices and the snapshot
 * date. Provenance (Receipts, content hashes, Disclosures, model-declared
 * semantics) travels in the embedded payload and in the tool's answer to the
 * model, which relays it; it is not printed on the page.
 *
 * Views over live data can ask the hosting app for a refresh. The page only
 * names views; the app reads the spec from the file, refreshes through the
 * Runtime and answers with new rows. Opened outside the app, it is a snapshot.
 */

/** Where a dataset came from, shown on the page and kept for tracing. */
export interface DashboardDataSource {
  readonly kind: "publication" | "derived";
  /** receiptId or derivedId. */
  readonly id: string;
  /** How the page names the source, e.g. "发布记录 …" or "派生数据集 …（…）". */
  readonly label: string;
  readonly contentHash: string;
  /** Disclosure summaries of the results behind the source. */
  readonly disclosures: readonly string[];
  /** A live publication the hosting app may refresh (ADR-0010). */
  readonly live?: boolean;
  readonly publishedAt?: string;
}

export interface DashboardRenderInput {
  readonly spec: DashboardSpec;
  /** JSON-safe rows keyed by `datasetKey`. */
  readonly datasets: DashboardDatasets;
  readonly sources: Readonly<Record<string, DashboardDataSource>>;
  /** Per view id: declared semantics the Physical Profile makes doubtful. */
  readonly checks: Readonly<Record<string, readonly SemanticsCheck[]>>;
  readonly renderer: ChartRendererVersions;
  /** Day the snapshot was built, shown in the page header, e.g. "2026-10-01". */
  readonly builtOn: string;
  /** Ties refresh messages to this document; the app checks it against the file it opened. */
  readonly nonce: string;
}

export interface DashboardAssets {
  /** The @data-agent/charts browser bundle. */
  readonly chartsSource: string;
  /** ECharts; without it charts show a placeholder instead of rendering. */
  readonly echartsSource?: string;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" })[character]!);
}

/** JSON that cannot close the surrounding script tag. */
function scriptJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, "\\u003c").replace(/[\u2028\u2029]/g, (c) => (c === "\u2028" ? "\\u2028" : "\\u2029"));
}

// A BI page: a header, rows of tiles, then sources and data notes. Tile sizes come from the spec's layout rows.
// Colours are the chart theme's, so the chrome around a chart matches the chart (ADR-0008 decision 5).
const STYLE = `:root{--bg:${THEME.page};--tile:${THEME.surface};--rule:${THEME.rule};--ink:${THEME.ink};--ink-soft:${THEME.inkSoft};--muted:${THEME.muted};--error:${THEME.bad};--bad:${THEME.bad};--good:${THEME.good};--focus:${THEME.focus};--context:${THEME.context};--accent:${PALETTE[0]};--shadow:0 1px 2px rgba(28,25,23,.04),0 6px 20px -14px rgba(28,25,23,.18)}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font-family:${THEME.font};-webkit-font-smoothing:antialiased}
.shell{max-width:1440px;margin:auto;padding:28px 32px 40px}
.page-head{display:flex;justify-content:space-between;align-items:flex-end;gap:24px;margin-bottom:20px}
h1{margin:0;font-size:26px;font-weight:700;letter-spacing:-.015em;line-height:1.25;display:flex;align-items:center;gap:12px}h1::before{content:"";flex:none;width:5px;height:24px;border-radius:3px;background:var(--accent)}
.stamp{color:var(--muted);font-size:12px;white-space:nowrap;padding:4px 10px;border:1px solid var(--rule);border-radius:999px;background:var(--tile)}
.scope{display:flex;flex-wrap:wrap;gap:6px;margin:10px 0 0 17px;padding:0;list-style:none;font-size:12px;color:var(--ink-soft)}.scope li{padding:3px 10px;background:var(--tile);border:1px solid var(--rule);border-radius:999px}
.board{display:flex;flex-direction:column;gap:16px}.row{display:grid;gap:16px;align-items:stretch}.panel{min-width:0}
.tile{background:var(--tile);border:1px solid var(--rule);border-radius:14px;box-shadow:var(--shadow);padding:18px 22px 16px;display:flex;flex-direction:column}
.tile h2{margin:0;font-size:15.5px;font-weight:650;line-height:1.45;color:var(--ink)}.subtitle{margin:4px 0 0;color:var(--muted);font-size:12px;line-height:1.5}
.chart{margin-top:10px;flex:none}.chart-unavailable{display:flex;align-items:center;justify-content:center;color:var(--muted);font-size:12px;background:var(--bg);border-radius:8px;padding:12px;text-align:center}
.kpi-caption{margin:4px 0 10px;color:var(--ink-soft);font-size:13px;font-weight:600}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:16px}
.card{position:relative;overflow:hidden;background:var(--tile);border:1px solid var(--rule);border-radius:14px;box-shadow:var(--shadow);padding:18px 22px 16px}.card::before{content:"";position:absolute;inset:0 0 auto;height:3px;background:var(--accent);opacity:.85}
.tile .cards{grid-template-columns:1fr;gap:0;margin-top:6px}.tile .card{box-shadow:none;border:0;border-top:1px solid var(--rule);border-radius:0;padding:12px 0}.tile .card::before{display:none}.tile .card:first-child{border-top:0}
.label{color:var(--muted);font-size:13px;font-weight:500}.value{font-size:32px;font-weight:700;margin-top:6px;letter-spacing:-.02em;font-variant-numeric:tabular-nums;line-height:1.15}.value .unit{margin-left:4px;font-size:13px;font-weight:500;color:var(--muted);letter-spacing:0}
.delta{margin-top:10px;font-size:12px;color:var(--muted);font-variant-numeric:tabular-nums;display:flex;align-items:center;gap:6px}.delta b{font-weight:600;color:var(--ink-soft);padding:2px 8px;border-radius:999px;background:var(--bg)}.delta.good b{color:var(--good);background:color-mix(in srgb,var(--good) 11%,transparent)}.delta.bad b{color:var(--bad);background:color-mix(in srgb,var(--bad) 11%,transparent)}
.table-wrap{overflow:auto;max-height:480px;margin-top:12px;border:1px solid var(--rule);border-radius:10px}table{width:100%;border-collapse:collapse;font-size:13px}
th,td{padding:9px 12px;border-bottom:1px solid var(--rule);text-align:left;white-space:nowrap}tbody tr:last-child td{border-bottom:0}th{color:var(--muted);font-weight:600;font-size:12px;background:var(--bg);position:sticky;top:0}
tbody tr:hover td{background:color-mix(in srgb,var(--accent) 5%,transparent)}th.num,td.num{text-align:right;font-variant-numeric:tabular-nums}
.notes{margin-top:8px;color:var(--muted);font-size:11.5px}.notes summary{cursor:pointer}.notes ul{margin:4px 0 0;padding-left:18px}
.version{margin-top:8px;display:flex;gap:10px;align-items:center;color:var(--muted);font-size:12px}.version button{display:none;border:1px solid var(--rule);background:var(--tile);border-radius:6px;padding:2px 10px;color:var(--ink);cursor:pointer}.hosted .version button{display:inline-block}.version .error{color:var(--error)}
.value-row{display:flex;align-items:flex-end;justify-content:space-between;gap:8px}.spark{width:104px;height:36px;flex:none;overflow:visible}.spark path{fill:none;stroke:var(--accent);stroke-width:1.75;stroke-linejoin:round;stroke-linecap:round;vector-effect:non-scaling-stroke}.spark circle{fill:var(--accent);stroke:var(--tile);stroke-width:1.5}
.tile .value-row{flex-direction:column;align-items:stretch}.tile .spark{width:100%;height:96px;margin-top:12px}.tile .spark circle{display:none}
.view-insights{border-left:4px solid var(--accent)}
.findings{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));margin-top:12px}.finding{padding:2px 24px;border-left:1px solid var(--rule)}.finding:first-child{border-left:0;padding-left:0}
.finding-value{font-size:30px;font-weight:700;letter-spacing:-.02em;font-variant-numeric:tabular-nums;line-height:1.2}.finding-value .unit{margin-left:3px;font-size:13px;font-weight:500;color:var(--muted);letter-spacing:0}.finding-value.bad{color:var(--bad)}.finding-value.good{color:var(--good)}.finding-value.focus{color:var(--focus)}
.finding-text{margin:6px 0 0;font-size:13.5px;line-height:1.65;color:var(--ink-soft);max-width:44em}
.bar-cell{display:flex;align-items:center;justify-content:flex-end;gap:10px}.bar-track{flex:1;max-width:200px;height:8px;background:var(--bg);border-radius:4px;overflow:hidden}.bar-fill{display:block;height:100%;background:var(--accent);opacity:.45;border-radius:4px}.bar-text{min-width:56px;text-align:right}
td.bad{color:var(--bad);font-weight:600}td.good{color:var(--good);font-weight:600}td.bad .bar-fill{background:var(--bad);opacity:.85}td.good .bar-fill{background:var(--good);opacity:.85}
@media(max-width:900px){.row{grid-template-columns:1fr!important}.shell{padding:16px}.page-head{flex-direction:column;align-items:flex-start}.scope{margin-left:0}.finding,.finding:first-child{border-left:0;padding:12px 0;border-top:1px solid var(--rule)}.finding:first-child{border-top:0;padding-top:0}}`;

// Plain ES2020 so it runs wherever the dashboard is opened; all data logic lives in DataAgentCharts.
const PAGE_SCRIPT = `(function(){
var D=window.__DATA_AGENT_DASHBOARD__,C=window.DataAgentCharts,host=document.getElementById("dashboard"),charts={},panels={},heights={},strips={},errors={},byId={};
D.spec.views.forEach(function(v){byId[v.id]=v});
function el(tag,cls,text){var e=document.createElement(tag);if(cls)e.className=cls;if(text!=null)e.textContent=text;return e}
function keyOf(v){return C.datasetKey(v.type==="chart"?v.chart.data:v.data)}
function cards(v,data,p){
  var box=el("div","cards");
  C.resolveKpiCards(v,data).forEach(function(c){
    var d=el("div","card"),value=el("div","value",c.value),line=el("div","value-row");value.title=c.fullValue;
    d.appendChild(el("div","label",c.label));if(c.unit)value.appendChild(el("span","unit",c.unit));line.appendChild(value);
    if(c.trend){var sp=C.sparklinePath(c.trend,104,36);if(sp.d)line.appendChild(spark(sp))}
    d.appendChild(line);
    if(c.delta){var delta=el("div",["delta",c.delta.direction,c.delta.tone].filter(Boolean).join(" "),c.delta.label||null);delta.appendChild(el("b",null,(c.delta.direction==="up"?"▲ ":c.delta.direction==="down"?"▼ ":"")+c.delta.value));d.appendChild(delta)}
    box.appendChild(d);
  });
  p.appendChild(box);
}
function spark(sp){
  var NS="http://www.w3.org/2000/svg",svg=document.createElementNS(NS,"svg"),path=document.createElementNS(NS,"path");
  svg.setAttribute("class","spark");svg.setAttribute("viewBox","0 0 104 36");svg.setAttribute("preserveAspectRatio","none");svg.setAttribute("aria-hidden","true");path.setAttribute("d",sp.d);svg.appendChild(path);
  if(sp.last){var dot=document.createElementNS(NS,"circle");dot.setAttribute("cx",sp.last[0]);dot.setAttribute("cy",sp.last[1]);dot.setAttribute("r","2.5");svg.appendChild(dot)}
  return svg;
}
function findings(v,data,p){
  var list=el("div","findings");
  C.resolveInsights(v,data).forEach(function(f){
    var row=el("div","finding"),num=el("div","finding-value"+(f.tone?" "+f.tone:""),f.value);num.title=f.fullValue;
    if(f.unit)num.appendChild(el("span","unit",f.unit));row.appendChild(num);row.appendChild(el("p","finding-text",f.text));list.appendChild(row);
  });
  p.appendChild(list);
}
function render(v){
  var data=D.datasets[keyOf(v)],source=D.sources[keyOf(v)]||{},p=panels[v.id],notes=[],checks=D.checks[v.id]||[];
  if(charts[v.id]){charts[v.id].dispose();delete charts[v.id]}
  p.textContent="";
  var title=v.type==="chart"?v.chart.title:v.title,subtitle=v.type==="chart"?v.chart.subtitle:v.subtitle;
  if(strips[v.id]){if(title)p.appendChild(el("p","kpi-caption",title+(subtitle?" · "+subtitle:"")))}
  else{if(title)p.appendChild(el("h2",null,title));if(subtitle)p.appendChild(el("p","subtitle",subtitle))}
  if(v.type==="chart"){
    var box=el("div","chart");box.style.height=heights[v.id]+"px";p.appendChild(box);
    var compiled=C.compileChart(v.chart,data,{target:"interactive",density:"compact",width:box.clientWidth||undefined,height:heights[v.id]});
    if(!compiled.ok){box.className="chart chart-unavailable";box.textContent="图表无法编译："+compiled.errors.map(function(e){return e.message}).join("；")}
    else if(!window.echarts){box.className="chart chart-unavailable";box.textContent="图表组件未加载，无法渲染此图表。"}
    else{charts[v.id]=echarts.init(box);charts[v.id].setOption(compiled.option);C.readerNotices(compiled.notices).forEach(function(n){notes.push(n.message)})}
  }else if(v.type==="table"){
    var shown=C.resolveTable(v,data),wrap=el("div","table-wrap"),table=el("table"),head=el("tr"),thead=el("thead"),body=el("tbody");
    shown.headers.forEach(function(h){head.appendChild(el("th",h.numeric?"num":null,h.label))});
    thead.appendChild(head);table.appendChild(thead);
    shown.rows.forEach(function(r,ri){var tr=el("tr");r.forEach(function(text,i){
      var m=shown.marks[ri][i],td=el("td",[shown.headers[i].numeric?"num":"",m&&m.tone?m.tone:""].join(" ").trim()||null);
      if(m&&m.bar!=null){var cell=el("div","bar-cell"),track=el("span","bar-track"),fill=el("span","bar-fill");fill.style.width=(m.bar*100).toFixed(1)+"%";track.appendChild(fill);cell.appendChild(track);cell.appendChild(el("span","bar-text",text));td.appendChild(cell)}
      else td.textContent=text;
      tr.appendChild(td)});body.appendChild(tr)});
    table.appendChild(body);wrap.appendChild(table);p.appendChild(wrap);
  }else if(v.type==="insights")findings(v,data,p);
  else cards(v,data,p);
  checks.forEach(function(c){notes.push(c.message)});
  if(notes.length){
    // Collapsed so tiles stay compact; a doubtful declaration opens it, since it changes how the numbers read.
    var details=el("details","notes"),ul=el("ul");if(checks.length)details.open=true;
    details.appendChild(el("summary",null,"说明 "+notes.length));notes.forEach(function(n){ul.appendChild(el("li",null,n))});details.appendChild(ul);p.appendChild(details);
  }
  if(source.live){
    var version=el("div","version");version.appendChild(el("span",null,"数据版本："+source.label));
    var button=el("button",null,"刷新数据");button.type="button";button.onclick=function(){refresh([v.id])};version.appendChild(button);
    if(errors[v.id])version.appendChild(el("span","error","刷新失败（"+errors[v.id]+"），仍显示上一版数据"));
    p.appendChild(version);
  }
}
C.dashboardRows(D.spec).forEach(function(row){
  var strip=row.views.length===1&&byId[row.views[0]].type==="kpi",line=el("div","row");
  line.style.gridTemplateColumns=strip?"1fr":row.widths.map(function(w){return w+"fr"}).join(" ");
  host.appendChild(line);
  row.views.forEach(function(id){
    var p=el("section","panel "+(strip?"kpi-strip":"tile view-"+byId[id].type));p.id="view-"+id;
    // Attach first: ECharts sizes a chart from its container, and a detached one measures zero.
    line.appendChild(p);panels[id]=p;heights[id]=C.ROW_CHART_HEIGHTS[row.height];if(strip)strips[id]=true;
  });
});
D.spec.views.forEach(function(v){if(panels[v.id])render(v)});
window.addEventListener("resize",function(){Object.keys(charts).forEach(function(id){charts[id].resize()})});
// Refresh bridge: only a hosting app that answers the handshake with this document's nonce can refresh it.
var pending={};
function post(message){message.nonce=D.nonce;window.parent.postMessage(message,"*")}
function refresh(viewIds){var requestId="r"+Date.now()+Math.random().toString(16).slice(2);pending[requestId]=viewIds;post({kind:"dashboard.refresh",requestId:requestId,viewIds:viewIds})}
window.addEventListener("message",function(event){
  var m=event.data||{};
  if(event.source!==window.parent||m.nonce!==D.nonce)return;
  if(m.kind==="dashboard.host"){document.body.classList.add("hosted");return}
  var viewIds=pending[m.requestId];if(!viewIds)return;delete pending[m.requestId];
  if(m.kind==="dashboard.refreshed"){
    Object.keys(m.datasets||{}).forEach(function(k){D.datasets[k]=m.datasets[k]});
    Object.keys(m.sources||{}).forEach(function(k){D.sources[k]=m.sources[k]});
    Object.keys(m.checks||{}).forEach(function(id){D.checks[id]=m.checks[id]});
    var changed=Object.keys(m.datasets||{});
    D.spec.views.forEach(function(v){if(changed.indexOf(keyOf(v))>=0){delete errors[v.id];render(v)}});
  }else if(m.kind==="dashboard.refresh_error"){
    viewIds.forEach(function(id){errors[id]=m.code||"REFRESH_FAILED"});
    D.spec.views.forEach(function(v){if(viewIds.indexOf(v.id)>=0)render(v)});
  }
});
if(window.parent!==window&&D.spec.views.some(function(v){return (D.sources[keyOf(v)]||{}).live}))post({kind:"dashboard.ready"});
})();`;

/** The subtitle's scope parts (data, period, basis, units) as chips; the skill writes them joined by " · ". */
function scopeList(subtitle: string | undefined): string {
  const parts = (subtitle ?? "").split(/\s*·\s*/).filter((part) => part.length > 0);
  return parts.length > 0 ? `<ul class="scope">${parts.map((part) => `<li>${escapeHtml(part)}</li>`).join("")}</ul>` : "";
}

export function renderDashboardHtml(input: DashboardRenderInput, assets: DashboardAssets): string {
  const { spec } = input;
  const payload = scriptJson({ spec, datasets: input.datasets, sources: input.sources, checks: input.checks, renderer: input.renderer, nonce: input.nonce });
  const live = Object.values(input.sources).some((source) => source.live);
  const stamp = live ? `实时数据 · ${input.builtOn} 生成，应用内可刷新` : `数据快照 · ${input.builtOn}`;
  const echarts = assets.echartsSource ? `<script>${assets.echartsSource}</script>` : "";
  return `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(spec.title)}</title><style>${STYLE}</style></head>
<body><main class="shell"><header class="page-head"><div><h1>${escapeHtml(spec.title)}</h1>${scopeList(spec.subtitle)}</div><div class="stamp">${escapeHtml(stamp)}</div></header>
<div id="dashboard" class="board"></div></main>
${echarts}<script>${assets.chartsSource}</script>
<script>window.__DATA_AGENT_DASHBOARD__=${payload};</script>
<script>${PAGE_SCRIPT}</script></body></html>`;
}
