/* GitHub Pages talks to Supabase for storage, editors and compute requests. */
const cloud = (() => {
  const config = window.INSPECTION_TEAM_CONFIG || {};
  const client = config.url && config.publishableKey
    ? import("https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.89.0/+esm")
      .then(({createClient}) => createClient(config.url, config.publishableKey))
    : null;

  async function db() {
    if (!client) throw new Error("team-config.js에 Supabase Project URL과 Publishable key를 입력하세요.");
    return client;
  }

  async function checked(request) {
    const {data, error} = await request;
    if (error) {
      const fault = new Error(error.message);
      if (error.code === "40001" || error.code === "23505") fault.status = 409;
      throw fault;
    }
    return data;
  }

  const map = row => ({
    data: [], trainingHistory: [], runs: [], ...row.data, id: row.id, revision: row.revision
  });
  const conflict = () => Object.assign(new Error("다른 팀원이 변경했습니다. 최신 상태를 확인한 뒤 다시 시도하세요."), {status: 409});
  const table = c => c.from("inspection_team_products");
  function decodePayload(product) {
    const {revision, ...data} = product;
    return data;
  }

  async function products(c, revisionsOnly=false) {
    const result = [];
    for (let start=0;; start += 500) {
      const part = await checked(table(c).select(revisionsOnly ? "id,revision" : "id,revision,data")
        .order("id").range(start,start+499));
      result.push(...(revisionsOnly ? part : part.map(map)));
      if (part.length<500) return result;
    }
  }

  async function get(c, pid, revision) {
    const row = await checked(table(c).select("id,revision,data").eq("id",pid).maybeSingle());
    if (!row || row.revision !== revision) throw conflict();
    return map(row);
  }

  async function save(c, product) {
    const row = await checked(table(c).update({revision:product.revision+1, data:decodePayload(product)})
      .eq("id",product.id).eq("revision",product.revision).select().maybeSingle());
    if (!row) throw conflict();
    return map(row);
  }

  async function isEditor(c) {
    const {data:{session}} = await c.auth.getSession();
    if (!session) return false;
    return Boolean(await checked(c.from("inspection_team_members").select("user_id").eq("user_id",session.user.id).maybeSingle()));
  }

  async function authorize(c) {
    if (!await isEditor(c)) throw new Error("등록된 팀 편집자 계정으로 로그인하세요.");
  }

  function imageFiles(form) {
    const files = form.getAll("images");
    if (!files.length || files.length>2500) throw new Error("한 번에 이미지 1~2500장을 선택하세요.");
    if (files.some(file => file.size>20*1024**2) || files.reduce((n,file)=>n+file.size,0)>512*1024**2)
      throw new Error("파일당 20MB, 전체 512MB 이내로 폴더를 나눠 주세요.");
    return files;
  }

  async function transfer(bucket, items, uploaded) {
    for (let i=0; i<items.length; i+=6) {
      const results=await Promise.allSettled(items.slice(i,i+6).map(async ({key,file})=>{
        await checked(bucket.upload(key,file,{contentType:file.type || "application/octet-stream"}));
        uploaded.push(key);
      }));
      const failed=results.find(r=>r.status==="rejected");
      if(failed) throw failed.reason;
      imageCount(Math.min(i+6,items.length),items.length);
    }
  }

  async function removeObjects(c, keys, bucketName="inspection-assets") {
    const bucket=c.storage.from(bucketName);
    for(let i=0;i<keys.length;i+=100) await bucket.remove(keys.slice(i,i+100));
  }

  async function registerFolder(c, product, form) {
    const label=form.get("label");
    const name=String(form.get("folder")||"").trim().slice(0,180);
    if (!name || ![NORMAL,...product.types].includes(label)) throw new Error("정답 유형과 이미지 폴더를 선택하세요.");
    const folder={id:crypto.randomUUID(),name,createdAt:new Date().toISOString()};
    const used=new Set([...product.data,...product.trainingHistory.flatMap(row=>row.entries || [])]
      .filter(entry=>entry.label===label).map(entry=>entry.digest));
    const items=[], fresh=[], uploaded=[];
    for (const file of imageFiles(form)) {
      const digest=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",await file.arrayBuffer())),
        x=>x.toString(16).padStart(2,"0")).join("");
      if (used.has(digest)) continue;
      used.add(digest);
      const asset="training/"+product.id+"/"+folder.id+"/"+items.length;
      items.push({key:asset,file});
      fresh.push({asset,digest,label,folder,name:file.name.slice(0,180)});
    }
    if(!fresh.length) throw new Error("같은 유형에 등록된 이미지입니다.");
    try {
      await transfer(c.storage.from("inspection-assets"),items,uploaded);
    } catch(error) {
      await removeObjects(c,uploaded);
      throw error;
    }
    // Keep bytes if the DB save response is lost after a successful commit.
    const saved=await save(c,{...product,data:[...product.data,...fresh]});
    return {product:saved,count:fresh.length};
  }

  async function queue(c, pid, revision, action, form) {
    const files=action==="inspect"?imageFiles(form):[];
    const id=await checked(c.rpc("inspection_begin",{pid,rev:revision,action,run_name:String(form?.get("name")||"").trim()}));
    if(files.length) {
      try {
        await transfer(c.storage.from("inspection-assets"),files.map((file,i)=>({file,key:"incoming/"+id+"/"+i})),[]);
        await checked(c.rpc("inspection_submit",{jid:id, filenames:files.map(file=>file.name.slice(0,180))}));
      } catch(error) {
        await c.rpc("inspection_cancel",{jid:id});
        throw error;
      }
    }
    return {id};
  }

  function newestVersion(product) {
    return Math.max(product.lastModelVersion||0,product.model?.version||0,...product.runs.map(run=>run.version||0));
  }

  function cleanFields(values) {
    const clean={};
    if ("name" in values) {
      clean.name=values.name.trim();
      if(!clean.name || clean.name.length>60) throw new Error("제품명은 1~60자로 입력하세요.");
    }
    if ("types" in values) {
      clean.types=values.types;
      if(clean.types.length>100 || clean.types.some(t=>t.length>100)) throw new Error("불량 유형은 최대 100개, 이름은 100자 이내로 입력하세요.");
    }
    return clean;
  }

  function updateProductTypes(product, types, renames = []) {
    const changes = new Map(renames);
    for (const [previous, current] of changes) {
      if (!product.types.includes(previous) || !types.includes(current)) {
        throw new Error("기존 유형과 새 유형을 확인하세요.");
      }
    }
    const aliases = new Map(Object.entries(product.typeAliases ?? {}));
    for (const [previous, current] of aliases) {
      aliases.set(previous, changes.get(current) ?? current);
    }
    for (const [previous, current] of changes) aliases.set(previous, current);
    const typeAliases = Object.fromEntries([...aliases].filter(([previous, current]) =>
      previous !== current && types.includes(current)));
    if (!changes.size) return {...product, types, typeAliases};

    const previousLabel = defectLabelFor(product);
    function renameEntry(entry) {
      const label = changes.get(previousLabel(entry.label));
      return label === undefined ? entry : {...entry, label};
    }
    const data = product.data.map(renameEntry);
    const trainingHistory = product.trainingHistory.map(row => ({
      ...row, entries:(row.entries || []).map(renameEntry)
    }));
    return {...product, types, typeAliases, data, trainingHistory};
  }

  async function api(path,{method="GET",data,body}={}) {
    const c=await db();
    const url=new URL(path,"https://inspection.invalid");
    const [resource,pid,segment,key,sub,index]=url.pathname.split("/").slice(2).map(decodeURIComponent);
    if (path==="/health") return checked(c.rpc("inspection_compute"));
    if (resource==="session") return {editor:await isEditor(c)};
    if (resource==="login") {
      const {error}=await c.auth.signInWithPassword(data);
      if(error) throw new Error("이메일과 비밀번호를 확인하세요.");
      if(!await isEditor(c)) {
        await c.auth.signOut({scope:"local"});
        throw new Error("이 계정은 팀 편집자로 등록되어 있지 않습니다.");
      }
      return {editor:true};
    }
    if(resource==="logout") return checked(c.auth.signOut({scope:"local"}));
    if(resource==="revisions") return products(c,true);
    if(resource==="jobs") {
      const task=await checked(c.rpc("inspection_job",{jid:pid}));
      if(!task) throw new Error("작업 이력을 찾을 수 없습니다.");
      if(task.state==="done") {
        const row=await checked(table(c).select("id,revision,data").eq("id",task.result.productId).single());
        const product=map(row);
        task.result=task.result.runId?{...task.result,product}:product;
      }
      return task;
    }
    if(resource!=="products") throw new Error("지원하지 않는 요청입니다.");
    if(method==="GET") return products(c);
    const revision=data?.revision ?? Number(url.searchParams.get("revision"));
    if(method==="POST" && ["train","inspect"].includes(segment)) return queue(c,pid,revision,segment,body);
    await authorize(c);
    if(!pid) {
      const clean=cleanFields(data);
      const id=crypto.randomUUID();
      const row=await checked(table(c).insert({id,data:{id,...clean,data:[],trainingHistory:[],runs:[],model:null}}).select().single());
      return map(row);
    }
    const p=await get(c,pid,revision);
    if (!segment && method==="PATCH") {
      const fields = cleanFields(data);
      const updated = fields.types ? updateProductTypes(p, fields.types, data.typeRenames) : p;
      return save(c,{...updated,...fields});
    }
    if (!segment && method==="DELETE") {
      const removed=await checked(table(c).delete().eq("id",pid).eq("revision",revision).select("id").maybeSingle());
      if(!removed) throw conflict();
      const inputKeys=[...p.data,...p.trainingHistory.flatMap(row=>row.entries||[])].map(e=>e.asset);
      const modelKeys=[p.model?.asset,...p.trainingHistory.map(row=>row.model?.asset)];
      const previewKeys=p.runs.flatMap(run=>run.records.map(rec=>rec.preview));
      await removeObjects(c,[...new Set([...inputKeys,...modelKeys].filter(Boolean))]);
      await removeObjects(c,previewKeys.filter(Boolean),"inspection-previews");
      return {deleted:pid};
    }
    if(segment==="folders" && method==="POST") return registerFolder(c,p,body);
    if(segment==="folders" && method==="DELETE") {
      const items=p.data.filter(entry=>entry.folder?.id===key);
      const saved=await save(c,{...p,data:p.data.filter(entry=>entry.folder?.id!==key)});
      await removeObjects(c,items.map(entry=>entry.asset).filter(Boolean));
      return saved;
    }
    if(segment==="models" && method==="DELETE") {
      const pos=p.trainingHistory.findIndex(row=>row.model.version===Number(key));
      if(pos<0) throw new Error("해당 모델 버전이 없습니다.");
      const history=p.trainingHistory.slice(0,pos);
      const saved=await save(c,{...p,trainingHistory:history,model:history.at(-1)?.model||null,
        requiresRetraining:false,lastModelVersion:newestVersion(p)});
      const removed=p.trainingHistory.slice(pos);
      await removeObjects(c,removed.flatMap(row=>[row.model?.asset,...(row.entries||[]).map(e=>e.asset)]).filter(Boolean));
      return saved;
    }
    const run=p.runs.find(item=>item.id===key);
    if(!run) throw new Error("검사 이력을 찾을 수 없습니다.");
    if(!sub && method==="PATCH") {
      run.name=data.name.trim().slice(0,80);
      if(!run.name) throw new Error("검사 이름을 입력하세요.");
    } else if (sub==="records" && method==="PUT") {
      const rec=run.records[Number(index)];
      if(rec?.status!==REVIEW || ![NORMAL,DEFECT].includes(data.status)
        || data.status===DEFECT && (!data.types.length || data.types.some(t=>!run.types.includes(t))))
        throw new Error("최종 판정과 불량 유형을 확인하세요.");
      rec.final={status:data.status,types:data.status===DEFECT?data.types:[]};
    } else throw new Error("지원하지 않는 요청입니다.");
    return save(c,p);
  }
  function preview(record) {
    return record.preview && config.url
      ? config.url.replace(/\/$/,"")+"/storage/v1/object/public/inspection-previews/"+record.preview.split("/").map(encodeURIComponent).join("/")
      : "";
  }

  return {api,preview};
})();
