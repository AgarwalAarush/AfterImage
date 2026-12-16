import { LearningDatabase } from "../src/lib/learning-storage";
import { createHash } from "node:crypto";
import { existsSync, unlinkSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { AssistantDatabase } from "../src/lib/assistant-storage";
// idle <live.sqlite>                       no active assistant work.
// restore <restored.sqlite> <backup.sqlite> pre-cutover rehearsal: migrate a restored copy, then prove it kept the backup's data.
// verify <restored.sqlite> <backup.sqlite>  post-cutover: both practice tables must exist and the restored copy must equal its backup.
const [mode,file,backupFile,...extra]=process.argv.slice(2);
if(!["idle","restore","verify"].includes(mode)||!file?.startsWith("/")||extra.length)throw Error("Invalid release check.");
if(mode==="idle"?backupFile!==undefined:!backupFile?.startsWith("/")||backupFile===file)throw Error("Restore checks need a distinct absolute backup path; idle checks take none.");
type Practice={revision:number;count:number;digest:string};
const hasTable=(db:DatabaseSync,name:string)=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
const countOf=(db:DatabaseSync,table:string)=>Number(db.prepare(`SELECT count(*) AS count FROM ${table}`).get()!.count);
const versionOf=(db:DatabaseSync)=>Number((db.prepare("SELECT version FROM state WHERE id=1").get() as {version:number}|undefined)?.version);
const same=(label:string,a:unknown,b:unknown)=>{if(a!==b)throw Error(`${label} differs from its backup.`);};
/** Null means this database predates practice; a half-present schema is always an error. */
function practiceOf(db:DatabaseSync):Practice|null{
  const version=hasTable(db,"practice_version"),items=hasTable(db,"practice_items");
  if(!version&&!items)return null;
  if(!version||!items)throw Error("Practice tables are incomplete.");
  const rows=db.prepare("SELECT id,revision FROM practice_version").all() as {id:number;revision:number}[];
  if(rows.length!==1||rows[0].id!==1||!Number.isSafeInteger(rows[0].revision)||rows[0].revision<0)throw Error("Practice revision is invalid.");
  const hash=createHash("sha256");let count=0;
  for(const row of db.prepare("SELECT kind,id,data FROM practice_items ORDER BY kind,id").iterate() as Iterable<{kind:string;id:string;data:string}>){
    hash.update(JSON.stringify([row.kind,row.id,row.data])+"\n");count++;
  }
  return {revision:rows[0].revision,count,digest:hash.digest("hex")};
}
const integrity=(db:DatabaseSync,label:string)=>{if(db.prepare("PRAGMA integrity_check").get()!.integrity_check!=="ok")throw Error(`${label} integrity failed.`);};
// Opening a WAL-mode copy read-only can create empty sidecars beside it; never leave
// any next to a retained backup.
const sidecars=backupFile?[`${backupFile}-wal`,`${backupFile}-shm`].filter(name=>!existsSync(name)):[];
const sql=new DatabaseSync(file,{readOnly:mode!=="restore"});
const saved=backupFile?new DatabaseSync(backupFile,{readOnly:true}):undefined;
try{
 const state=JSON.parse((sql.prepare("SELECT data FROM state WHERE id=1").get() as {data:string}).data);
 const legacy=state.assistantRequests||[];
 if(mode==="idle"){
  const now=Date.now(),active=legacy.filter((t:{status:string;createdAt:string;leaseUntil?:string})=>t.status==="queued"?now-Date.parse(t.createdAt)<120000:t.status==="running"&&Date.parse(t.leaseUntil||"")>now);
  if(active.length)throw Error("Assistant work is active. Let it finish before installation.");
  if(sql.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='assistant_turns'").get()){
    const turns=sql.prepare("SELECT data FROM assistant_turns WHERE status IN ('queued','running')").all() as {data:string}[];
    if(turns.some(row=>{const t=JSON.parse(row.data);return t.status==="queued"?now-Date.parse(t.createdAt)<120000:Date.parse(t.leaseUntil||"")>now;}))
      throw Error("Assistant conversations have active work. Let it finish before installation.");
  }
  console.log(JSON.stringify({activeLegacyTurns:0}));
 }else{
  const original=saved!;
  integrity(original,"Backup");
  const before=practiceOf(original);
  if(mode==="restore"){new AssistantDatabase(sql);new LearningDatabase(sql);}
  integrity(sql,"Restore");
  for(const old of legacy){const row=sql.prepare("SELECT data FROM assistant_turns WHERE id=?").get(old.id) as {data:string}|undefined;if(!row)throw Error("Legacy turn missing.");const turn=JSON.parse(row.data);if(turn.question!==old.question||turn.selection!==old.selection||turn.answer!==old.answer)throw Error("Legacy content mismatch.");}
  same("State version",versionOf(sql),versionOf(original));
  const restored=practiceOf(sql);
  if(!restored)throw Error("Practice tables are required.");
  const tables=["assistant_conversations","assistant_turns","assistant_migrations","documents"];
  if(mode==="verify"){
    // A post-cutover backup already contains practice; the restore must be the same data.
    if(!before)throw Error("Backup lacks practice tables; it is not a post-cutover backup.");
    for(const table of tables)same(`${table} count`,countOf(sql,table),countOf(original,table));
  }else{
    // A pre-cutover backup may predate assistant/practice tables; migration may add rows but never lose them.
    for(const table of tables)if(hasTable(original,table)&&countOf(sql,table)<countOf(original,table))throw Error(`${table} lost rows during restore.`);
    if(hasTable(original,"documents"))same("documents count",countOf(sql,"documents"),countOf(original,"documents"));
  }
  const expected=before??{revision:0,count:0};
  same("Practice revision",restored.revision,expected.revision);
  same("Practice item count",restored.count,expected.count);
  if(before)same("Practice items",restored.digest,before.digest);
  const counts=Object.fromEntries([...tables,"practice_version","practice_items"].map(table=>[table,countOf(sql,table)]));
  console.log(JSON.stringify({integrity:"ok",retainedLegacyTurns:legacy.length,counts,practice:{revision:restored.revision,items:restored.count}}));
 }
}finally{
  sql.close();saved?.close();
  for(const name of sidecars)if(existsSync(name))unlinkSync(name);
}
