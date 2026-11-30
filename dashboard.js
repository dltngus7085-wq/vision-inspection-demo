let page = "대시보드";
let connected = false, compute = false, activeEngine = "", editor = false;
let dashProduct = "", days = 0, resultFilter = "";

const palette = ["#2563eb","#0d8b78","#d78527","#7659af","#d05d70","#5285a0"];
const statusColors = ["#137c68","#bd4456","#b97710"];
function permittedButton(label, action, primary=false) {
  const control = button(label, action, primary);
  if (!editor || !connected) {
    control.disabled = true;
    control.title = connected ? "편집자 로그인 후 사용" : "서버 연결 후 사용";
  }
  return control;
}
function openPage(next) {
  page = next;
  if (TABS.includes(next)) {
    currentTab = next;
    if (!products.some(p=>p.id===currentId)) currentId = products[0]?.id || null;
  } else currentId = null;
  selectedRun = selectedReview = null;
  historyQuery = "";
  render();
}
function shell() {
  const nav = byId("rail-nav");
  nav.replaceChildren();
  for (const name of ["대시보드","제품 관리",...TABS]) {
    const b = button(name,()=>openPage(name));
    if(name===page) b.setAttribute("aria-current","page");
    nav.append(b);
  }
  byId("workspace-status").textContent = !connected ? "공동 저장소 연결 확인 중" :
    !compute ? "공동 저장소 연결 · 작업기 꺼짐" : activeEngine.startsWith("rgb") ? "공동 저장소 연결 · CPU 작업기" : "공동 저장소 연결 · GPU 작업기";
  const login = byId("login-toggle");
  login.textContent = editor ? "편집자 로그아웃" : "편집자 로그인";
  login.disabled = !connected;
}
function chooseProduct() {
  const pick = selectInput("workspace-product",products.map(p=>({value:p.id,label:p.name})),currentId);
  pick.setAttribute("aria-label","작업 제품");
  pick.onchange = ()=>{ currentId=pick.value; selectedRun=selectedReview=null; historyQuery=""; render(); };
  return pick;
}
function dateKey(value) {
  return new Date(value).toLocaleDateString("sv-SE",{timeZone:"Asia/Seoul"});
}
function dashboard() {
  const pick = selectInput("dash-product",[{label:"전체 제품",value:""},...products.map(p=>({label:p.name,value:p.id}))],dashProduct);
  const period = selectInput("dash-days",[{label:"전체 기간",value:"0"},{label:"최근 7일",value:"7"},{label:"최근 30일",value:"30"}],String(days));
  pick.setAttribute("aria-label","대시보드 제품");period.setAttribute("aria-label","집계 기간");
  pick.onchange=()=>{dashProduct=pick.value;render();};period.onchange=()=>{days=Number(period.value);render();};
  app.append(container("page-head",container("",element("h1","외관불량 판정 대시보드"),element("p","반도체 · 전자부품 검사 현황")),container("tools",period,pick)));
  const runs = products.filter(p=>!dashProduct||dashProduct===p.id).flatMap(p=>(p.runs||[]).map(r=>({p,r})))
    .filter(({r})=>!days||dateKey(r.date)>=dateKey(Date.now()-(days-1)*86400000)).sort((a,b)=>new Date(b.r.date)-new Date(a.r.date));
  const counts = new Map(), typeCounts = new Map(), daily = new Map(), latest = [];
  let size=0;
  for(const {p,r} of runs) {
    const key=dateKey(r.date);
    if(!daily.has(key)) daily.set(key,[0,0,0]);
    r.records.forEach((rec,i)=>{
      const status=resolvedStatus(rec);
      size++; counts.set(status,(counts.get(status)||0)+1);
      const idx=[NORMAL,DEFECT,REVIEW].indexOf(status);
      if(idx>=0) daily.get(key)[idx]++;
      if(status===DEFECT) for(const t of resolvedTypes(rec)||[]) typeCounts.set(t,(typeCounts.get(t)||0)+1);
      if(latest.length<5 && (!resultFilter||resultFilter===status)) latest.push({p,r,rec,i});
    });
  }
  const kpis=container("kpis");
  const labels=["총 검사 이미지","정상 판정","불량 판정","재검토 필요","검사 이력"];
  [size,...[NORMAL,DEFECT,REVIEW].map(s=>counts.get(s)||0),runs.length].forEach((n,i)=>{
    const card=container("kpi",element("span",labels[i]),element("strong",n.toLocaleString()),element("small",i===4?"회":i===0?"장":(size?(100*n/size).toFixed(1):"0")+"%"));
    card.style.setProperty("--tone",["#205bd7",...statusColors,"#7556ae"][i]);kpis.append(card);
  });
  const recent=panel("최근 검사 결과"), dist=panel("불량 유형별 분포"), trend=panel("최근 7일 검사 추이"), log=panel("최근 검사 이력");
  const filter=selectInput("recent-status",[{label:"전체 판정",value:""},NORMAL,DEFECT,REVIEW],resultFilter);
  filter.setAttribute("aria-label","최근 결과 판정");filter.onchange=()=>{resultFilter=filter.value;render();};
  recent.append(container("row",recent.firstChild,container("tools",filter)));
  function inspectRun(p,r,rec,i) {
    currentId=p.id; selectedRun=r.id; selectedReview=i;
    currentTab=page=rec?.status===REVIEW?"관리자 검토":"결과 분석"; render();
  }
  const cards=container("recent");
  for(const {p,r,rec,i} of latest) {
    const b=button("",()=>inspectRun(p,r,rec,i)); b.className="sample";
    const img=rec.hasImage?reviewImage(p,r,rec,i):container("placeholder",element("small","이미지 없음"));
    b.append(element("span",resolvedStatus(rec),{class:"tag"}),img,element("strong",rec.name),element("small",p.name));cards.append(b);
  }
  recent.append(latest.length?cards:element("p","표시할 검사 이미지가 없습니다.",{class:"blank"}));
  const entries=[...typeCounts].sort((a,b)=>b[1]-a[1]);
  const total=entries.reduce((a,b)=>a+b[1],0), stops=[], legend=element("ul",undefined,{class:"legend"});
  let pos=0;
  entries.forEach(([name,n],i)=>{const c=palette[i%palette.length];stops.push(c+" "+pos+"% "+(pos+=100*n/total)+"%");
    const li=element("li");li.append(dot(c),document.createTextNode(name+" · "+n+"건"));legend.append(li);});
  const ring=container("ring",element("b",total.toLocaleString()));if(total)ring.style.background="conic-gradient("+stops.join(",")+")";
  dist.append(container("dist",ring,total?legend:element("small","확정된 불량 유형이 없습니다.")),element("small","한 이미지의 복수 유형은 각각 1건으로 집계합니다."));
  const now=Date.now(), week=Array.from({length:7},(_,i)=>dateKey(now-(6-i)*86400000));
  const graph=document.createElementNS("http://www.w3.org/2000/svg","svg");
  graph.setAttribute("viewBox","0 0 360 110");graph.setAttribute("class","trend");graph.setAttribute("aria-label","최근 7일 정상, 불량, 검토 대기 건수");
  const values=week.map(d=>daily.get(d)||[0,0,0]), max=Math.max(1,...values.flat());
  [NORMAL,DEFECT,REVIEW].forEach((s,i)=>{
    const line=document.createElementNS(graph.namespaceURI,"polyline");
    line.setAttribute("points",values.map((v,j)=>(6+58*j)+","+(104-98*v[i]/max)).join(" "));
    line.setAttribute("stroke",statusColors[i]);line.setAttribute("fill","none");line.setAttribute("stroke-width","2.5");graph.append(line);
    const key=element("span",undefined,{class:"key"});key.append(dot(statusColors[i]),document.createTextNode(s));trend.append(key);
  });
  trend.append(graph,container("axis",...week.map(d=>element("small",d.slice(5)))));
  if(runs.length)log.append(table(["제품","검사 이름","이미지"],runs.slice(0,5).map(({p,r})=>[p.name,button(runName(r),()=>inspectRun(p,r)),r.records.length+"장"])));
  else log.append(element("p","검사를 완료하면 이곳에 기록됩니다.",{class:"blank"}));
  app.append(kpis,container("dash-grid",recent,dist,trend,log));
}
function dot(color){const d=element("i",undefined,{class:"dot"});d.style.background=color;return d;}
let pendingRefresh=false;
async function syncWorkspace(manual=false) {
  if (refreshing || busy) return;
  refreshing=true;
  try {
    const [revisions, session, worker]=await Promise.all([
      api("/api/revisions"), api("/api/session"),
      api("/health").catch(()=>({compute:false,engine:""}))
    ]);
    const changed=!connected||compute!==worker.compute||activeEngine!==worker.engine||editor!==session.editor;
    const editorChanged=editor!==session.editor;
    const engineChanged=activeEngine!==(worker.engine||"");
    pendingRefresh ||= changed || hasNewRevisions(revisions);
    connected=true; compute=worker.compute; activeEngine=worker.engine||""; editor=session.editor;
    if(manual || editorChanged || canRefresh() && pendingRefresh) {
      products=await api("/api/products");
      pendingRefresh=false;
      render();
    } else if (changed) {
      // A worker going offline must disable requests even during form edits.
      for (const control of document.querySelectorAll("[data-compute-action]")) {
        if(!compute || engineChanged) control.disabled=true;
      }
      shell();
    }
    byId("workspace-status").title="";
  } catch(error) {
    const wasConnected=connected;
    connected=compute=editor=false;
    if(wasConnected||manual) render();
    byId("workspace-status").title=error.message;
    if(manual) taskStatus("error","공동 작업공간 연결 오류",error.message);
  } finally {refreshing=false;}
}
byId("login-toggle").onclick=async()=>{
  if(!editor){byId("login-error").textContent="";byId("login-dialog").showModal();return;}
  try {await api("/api/logout",{method:"POST"});editor=false;render();}
  catch(error){taskStatus("error","로그아웃 오류",error.message);}
};
byId("login-form").onsubmit=async e=>{
  e.preventDefault();
  const password=byId("editor-password");
  try {
    await api("/api/login",{method:"POST",data:{email:byId("editor-email").value.trim(),password:password.value}});
    editor=true;byId("login-dialog").close();render();
  } catch(error){byId("login-error").textContent=error.message;}
  finally{password.value="";}
};
render();syncWorkspace(true);
setInterval(()=>syncWorkspace(),4000);
window.addEventListener("focus",()=>syncWorkspace());
