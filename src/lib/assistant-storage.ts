import { DatabaseSync } from "node:sqlite";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { macserverRequest } from "./macserver-client";
import { assistantTargetSchema, conversationAskSchema, isActiveTurn, publicTurn, type AssistantEvidence, type AssistantTarget, type Conversation, type StoredAssistantTurn } from "./assistant-model";
import type { AppState } from "./types";
import { LearningDatabase } from "./learning-storage";
import {
  learningAiCapability, learningAiRequestSchema, learningEvidenceSchema, learningReply,
  type LearningAiRequest, type LearningAiRejection, type LearningAiResult, type LearningAiSubmission, type LearningContext, type LearningPaperEvidence,
} from "./learning-ai";

const uuid = z.string().uuid();
const sourceSchema = z.object({id:z.string().max(160),label:z.string().max(500),url:z.string().max(2048),excerpt:z.string().max(20000),kind:z.enum(["paper","lesson","notecard"]).optional(),sectionId:z.string().max(160).optional()});
const evidenceSchema = z.object({title:z.string().max(500),arxivId:z.string().max(80),lessonDigest:z.string().optional(),digest:z.string().length(64),sources:z.array(sourceSchema).max(64),material:z.unknown(),scope:z.string().max(300)});
export const assistantOperationSchema = z.discriminatedUnion("op", [
  z.object({op:z.literal("list"),target:assistantTargetSchema,cursor:z.string().max(200).optional()}),
  z.object({op:z.literal("turns"),conversationId:z.string().max(200),before:z.string().max(200).optional()}),
  z.object({op:z.literal("get"),id:uuid}),
  z.object({op:z.literal("source"),id:uuid,sourceId:z.string().max(160)}),
  z.object({op:z.literal("enqueue"),input:conversationAskSchema,evidence:evidenceSchema}),
  z.object({op:z.literal("learningCheck"),input:learningAiRequestSchema}),
  z.object({op:z.literal("learningEnqueue"),input:learningAiRequestSchema,evidence:learningEvidenceSchema}),
  z.object({op:z.literal("learningGet"),id:uuid}),
  z.object({op:z.literal("cancel"),id:uuid}),
  z.object({op:z.literal("claim"),capability:z.literal(learningAiCapability).optional()}),
  z.object({op:z.literal("update"),id:uuid,leaseToken:uuid,action:z.enum(["update","complete","heartbeat","fail"]),answer:z.string().max(32000).optional()}),
]);
export type AssistantOperation = z.infer<typeof assistantOperationSchema>;

function learningTarget(input:Pick<LearningAiRequest, "mode" | "paperIds">){
  return createHash("sha256").update(JSON.stringify([input.mode,[...input.paperIds].sort()])).digest("hex");
}

type StoredLearningTurn = Pick<StoredAssistantTurn, "id" | "conversationId" | "status" | "answer" | "createdAt" | "updatedAt" | "error" | "leaseToken" | "leaseUntil"> & {
  learning: true;
  // Keep the private data in the same field that older chat projections redact.
  evidence: { input: Omit<LearningAiRequest, "sessionId"> & { sessionId?: string }; papers: LearningPaperEvidence[]; reply?: string; sources: [] };
};
type StoredTurn = (StoredAssistantTurn & { learning?: never }) | StoredLearningTurn;

/** The bridge owns transactions; no read/modify/write loop crosses the network. */
export class AssistantDatabase {
  private readonly practice: LearningDatabase;

  constructor(readonly db: DatabaseSync) {
    db.exec(`PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS assistant_conversations (id TEXT PRIMARY KEY, kind TEXT NOT NULL, target_id TEXT NOT NULL, title TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS assistant_conversations_target ON assistant_conversations(kind,target_id,updated_at,id);
      CREATE TABLE IF NOT EXISTS assistant_turns (id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES assistant_conversations(id), created_at TEXT NOT NULL, status TEXT NOT NULL, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS assistant_turns_conversation ON assistant_turns(conversation_id,created_at,id);
      CREATE INDEX IF NOT EXISTS assistant_turns_status ON assistant_turns(status);
      CREATE TABLE IF NOT EXISTS assistant_migrations (id TEXT PRIMARY KEY);`);
    this.practice = new LearningDatabase(db);
    this.transaction(() => {
      if (db.prepare("SELECT id FROM assistant_migrations WHERE id='legacy-v1'").get()) return;
      const table=db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='state'").get();
      const row=table?db.prepare("SELECT data FROM state WHERE id=1").get() as {data:string}|undefined:undefined;
      if(row){
        const state=JSON.parse(row.data) as AppState;
        for(const old of state.assistantRequests||[]){
          const paper=state.papers.find(p=>p.id===old.paperId);
          const conversationId=`legacy-${old.paperId}`;
          const evidence:AssistantEvidence={title:paper?.title||old.paperId,arxivId:paper?.arxivId||old.paperId,digest:createHash("sha256").update(JSON.stringify(paper?.sources||[])).digest("hex"),sources:[...(paper?.sources||[]),...(paper?.recall?[{id:"notecard",label:"AfterImage notecard",url:`/papers/${old.paperId}`,excerpt:JSON.stringify(paper.recall),kind:"notecard" as const}]:[])],material:{notecard:paper?.recall||null,legacySnapshot:true},scope:"Legacy answer: sources captured at migration; the original answer-time source version is unavailable."};
          db.prepare("INSERT OR IGNORE INTO assistant_conversations VALUES (?,?,?,?,?,?)").run(conversationId,"paper",old.paperId,"Previous conversation",old.createdAt,old.updatedAt);
          db.prepare("UPDATE assistant_conversations SET created_at=min(created_at,?),updated_at=max(updated_at,?) WHERE id=?").run(old.createdAt,old.updatedAt,conversationId);
          this.save({...old,conversationId,evidence,evidenceDigest:evidence.digest,sources:evidence.sources.map(({excerpt,...source})=>source)});
        }
      }
      db.prepare("INSERT INTO assistant_migrations VALUES ('legacy-v1')").run();
    });
  }
  transaction<T>(fn:()=>T):T{this.db.exec("BEGIN IMMEDIATE");try{const result=fn();this.db.exec("COMMIT");return result;}catch(error){this.db.exec("ROLLBACK");throw error;}}
  private save(turn:StoredTurn){
    this.db.prepare("INSERT INTO assistant_turns VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status,data=excluded.data").run(turn.id,turn.conversationId,turn.createdAt,turn.status,JSON.stringify(turn));
    this.db.prepare("UPDATE assistant_conversations SET updated_at=max(updated_at,?) WHERE id=?").run(turn.updatedAt,turn.conversationId);
  }
  private get(id:string){const row=this.db.prepare("SELECT data FROM assistant_turns WHERE id=?").get(id) as {data:string}|undefined;return row?JSON.parse(row.data) as StoredTurn:null;}
  private expired(turn:StoredTurn,now:number){
    return isActiveTurn(turn)&&(turn.status==="queued"?now-Date.parse(turn.createdAt)>120000:!turn.leaseUntil||Date.parse(turn.leaseUntil)<now);
  }
  private failedExpiry<T extends StoredTurn>(turn:T,now:number):T{
    return {...turn,status:"failed",error:"The assistant did not respond in time. You can ask again.",updatedAt:new Date(now).toISOString(),leaseToken:undefined,leaseUntil:undefined};
  }
  private visible(turn:StoredAssistantTurn,now:number){return publicTurn(this.expired(turn,now)?this.failedExpiry(turn,now):turn);}
  private expire(now:number){
    const rows=this.db.prepare("SELECT data FROM assistant_turns WHERE status IN ('queued','running')").all() as {data:string}[];
    for(const row of rows){
      const turn=JSON.parse(row.data) as StoredTurn;
      if(this.expired(turn,now))this.finishExpired(turn,now);
    }
  }
  private finishExpired<T extends StoredTurn>(turn:T,now:number):T{
    const failed=this.failedExpiry(turn,now);
    if(failed.learning)this.finishLearning(failed,now);
    this.save(failed);
    return failed;
  }
  /** Read-only readiness; never claims work or returns any stored content. */
  queueReadiness(now=Date.now()):{ready:boolean;recheckAt?:number}{
    const rows=this.db.prepare("SELECT data FROM assistant_turns WHERE status IN ('queued','running')").all() as {data:string}[];
    const turns=rows.map(row=>JSON.parse(row.data) as StoredTurn).filter(turn=>!this.expired(turn,now));
    const running=turns.find(turn=>turn.status==="running");
    if(running)return {ready:false,recheckAt:Date.parse(running.leaseUntil!)+1};
    return {ready:turns.some(turn=>turn.status==="queued")};
  }
  private admission(conversationId:string | undefined,now:number):LearningAiRejection | null {
    const counts=this.db.prepare("SELECT count(*) AS count FROM assistant_turns WHERE created_at>=?");
    if(Number(counts.get(new Date(now-3600000).toISOString())!.count)>=20||Number(counts.get(new Date(now-86400000).toISOString())!.count)>=60)
      return {status:429,error:"Your assistant limit has been reached (20 questions/hour, 60/day)."};
    const active=(this.db.prepare("SELECT data FROM assistant_turns WHERE status IN ('queued','running')").all() as {data:string}[])
      .map(row=>JSON.parse(row.data) as StoredTurn).filter(turn=>!this.expired(turn,now));
    if(conversationId && active.some(turn=>turn.conversationId===conversationId))
      return {status:409,error:"A reply is already in progress in this chat."};
    return active.length>=3 ? {status:429,error:"The assistant is busy. Wait for a reply to finish."} : null;
  }
  private learningCheck(input:LearningAiRequest,now:number):LearningAiSubmission | LearningAiRejection | null {
    const existing=this.get(input.id);
    if(existing){
      const original=existing.learning?existing.evidence.input:undefined;
      if(original && original.sessionId===input.sessionId && original.sessionUpdatedAt===input.sessionUpdatedAt &&
        original.conversationId===input.conversationId &&
        original.input===input.input && original.generateCards===input.generateCards &&
        (original.focus||"")===(input.focus||"") && learningTarget(original)===learningTarget(input)){
        return {id:existing.id,conversationId:existing.conversationId};
      }
      return {status:409,error:"Request identifier is already in use."};
    }
    if(input.conversationId){
      const row=this.db.prepare("SELECT target_id FROM assistant_conversations WHERE id=? AND kind='learning'")
        .get(input.conversationId) as {target_id:string} | undefined;
      if(!row)return {status:404,error:"Learning conversation not found."};
      if(row.target_id!==learningTarget(input)){
        return {status:409,error:"This learning conversation uses another mode or paper selection."};
      }
    }
    return this.admission(input.conversationId,now);
  }
  private learningResult(turn:StoredLearningTurn,now:number):LearningAiResult {
    const visible=this.expired(turn,now)?this.failedExpiry(turn,now):turn;
    const {status,error}=visible;
    return {id:turn.id,conversationId:turn.conversationId,sessionId:turn.evidence.input.sessionId,status,error,...learningReply(visible.evidence.reply||"",{
      papers:turn.evidence.papers,generateCards:turn.evidence.input.generateCards,
    },status==="complete")};
  }
  private matchingPending(turn:StoredLearningTurn) {
    const id=turn.evidence.input.sessionId;
    const session=id ? this.practice.session(id) : this.practice.pendingSession(turn.id);
    return session?.pending?.id===turn.id && session.conversationId===turn.conversationId && !session.completedAt
      ? session : undefined;
  }
  private finishLearning(turn:StoredLearningTurn,now:number){
    const result=this.learningResult(turn,now);
    if(result.status==="complete" && !result.answer.trim()){
      turn.status="failed";
      turn.error="The tutor returned an empty response. You can ask again.";
    }
    const session=this.matchingPending(turn);
    if(session)this.practice.finishTutor(session,result.answer,result.cards,turn.status==="complete" ? undefined
      : turn.error || "The tutor could not finish. You can ask again.",now);
  }
  private getLearning(id:string,now:number){
    const turn=this.get(id);
    if(!turn?.learning)return null;
    // Ordinarily the worker commits the terminal state. Reconcile expired work
    // and legacy terminal rows even when no worker is connected.
    if(this.expired(turn,now) || (!isActiveTurn(turn) && this.matchingPending(turn))){
      return this.transaction(()=>{
        const latest=this.get(id);
        if(!latest?.learning)return null;
        if(this.expired(latest,now))return this.learningResult(this.finishExpired(latest,now),now);
        if(!isActiveTurn(latest)){
          const status=latest.status;
          this.finishLearning(latest,now);
          if(latest.status!==status)this.save(latest);
        }
        return this.learningResult(latest,now);
      });
    }
    return this.learningResult(turn,now);
  }
  private learningContext(turn:StoredLearningTurn,now:number):LearningContext {
    const {input,papers}=turn.evidence;
    const past=this.db.prepare(`SELECT data FROM assistant_turns WHERE conversation_id=? AND status='complete'
      AND created_at<=? ORDER BY created_at DESC,id DESC LIMIT 6`).all(turn.conversationId,turn.createdAt) as {data:string}[];
    const history=past.reverse().map(row=>{
      const entry=JSON.parse(row.data) as StoredLearningTurn;
      return {input:entry.evidence.input.input.slice(0,2500),answer:this.learningResult(entry,now).answer.slice(0,3000)};
    });
    const since=new Date(now-90*86400000).toISOString();
    const questions=this.db.prepare(`SELECT json_extract(t.data,'$.question') AS question,t.created_at
      FROM assistant_turns t JOIN assistant_conversations c ON c.id=t.conversation_id
      WHERE c.kind='paper' AND c.target_id=? AND t.status='complete' AND t.created_at BETWEEN ? AND ?
      ORDER BY t.created_at DESC,t.id DESC LIMIT 4`);
    const candidates=input.paperIds.flatMap(paperId=>(questions.all(paperId,since,turn.createdAt) as {question:string;created_at:string}[])
      .map(row=>({paperId,question:row.question.slice(0,600),at:row.created_at})));
    const seen=new Set<string>();
    const earlierQuestions:{paperId:string;question:string}[]=[];
    for(const {paperId,question} of candidates.sort((a,b)=>b.at.localeCompare(a.at))){
      const key=JSON.stringify([paperId,question]);
      if(seen.has(key))continue;
      earlierQuestions.push({paperId,question});
      seen.add(key);
      if(earlierQuestions.length===12)break;
    }
    // Practice is optional. Only the prompts of recent difficult cards for
    // this selection cross into tutor context, never private notes or solutions.
    const practice = this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='practice_items'").get();
    const difficultQuestions = practice ? this.db.prepare(`
      SELECT json_extract(data,'$.paperId') AS paperId, substr(json_extract(data,'$.question'), 1, 600) AS question
      FROM practice_items
      WHERE kind='card' AND json_extract(data,'$.paperId') IN (SELECT value FROM json_each(?))
        AND json_extract(data,'$.lastGrade') IN ('again','hard')
        AND json_extract(data,'$.lastReviewedAt') BETWEEN ? AND ?
      ORDER BY json_extract(data,'$.lastReviewedAt') DESC, id LIMIT 6`)
      .all(JSON.stringify(input.paperIds), since, turn.createdAt) as LearningContext["difficultQuestions"] : [];
    return {
      kind:learningAiCapability,mode:input.mode,input:input.input,generateCards:input.generateCards,
      focus:input.focus,papers,history,earlierQuestions,difficultQuestions,
    };
  }
  execute(raw:AssistantOperation,now=Date.now()):unknown{
    const op=assistantOperationSchema.parse(raw);
    if(op.op==="list"){
      const cursor=op.cursor?this.db.prepare("SELECT updated_at,id FROM assistant_conversations WHERE id=? AND kind=? AND target_id=?").get(op.cursor,op.target.kind,op.target.id) as Record<string,string>|undefined:undefined;
      const rows=(cursor?this.db.prepare("SELECT * FROM assistant_conversations WHERE kind=? AND target_id=? AND (updated_at,id)<(?,?) ORDER BY updated_at DESC,id DESC LIMIT 21").all(op.target.kind,op.target.id,cursor.updated_at,cursor.id):this.db.prepare("SELECT * FROM assistant_conversations WHERE kind=? AND target_id=? ORDER BY updated_at DESC,id DESC LIMIT 21").all(op.target.kind,op.target.id)) as Record<string,string>[];
      const page=rows,more=page.length>20;page.length=Math.min(page.length,20);
      return {items:page.map(r=>({id:r.id,target:{kind:r.kind,id:r.target_id},title:r.title,createdAt:r.created_at,updatedAt:r.updated_at})),nextCursor:more?page.at(-1)!.id:null};
    }
    if(op.op==="turns"){
      const conversation=this.db.prepare("SELECT * FROM assistant_conversations WHERE id=?").get(op.conversationId) as Record<string,string>|undefined;
      if(!conversation||conversation.kind==="learning")return null;
      const cursor=op.before?this.db.prepare("SELECT created_at,id FROM assistant_turns WHERE id=? AND conversation_id=?").get(op.before,op.conversationId) as Record<string,string>|undefined:undefined;
      const rows=(cursor?this.db.prepare("SELECT data FROM assistant_turns WHERE conversation_id=? AND (created_at,id)<(?,?) ORDER BY created_at DESC,id DESC LIMIT 41").all(op.conversationId,cursor.created_at,cursor.id):this.db.prepare("SELECT data FROM assistant_turns WHERE conversation_id=? ORDER BY created_at DESC,id DESC LIMIT 41").all(op.conversationId)) as {data:string}[];
      const page=rows.map(r=>JSON.parse(r.data) as StoredAssistantTurn),more=page.length>40;page.length=Math.min(page.length,40);
      return {conversation:{id:conversation.id,target:{kind:conversation.kind as AssistantTarget["kind"],id:conversation.target_id},title:conversation.title,createdAt:conversation.created_at,updatedAt:conversation.updated_at} satisfies Conversation,items:page.reverse().map(turn=>this.visible(turn,now)),nextCursor:more?page[0].id:null};
    }
    if(op.op==="learningCheck")return this.learningCheck(op.input,now);
    if(op.op==="learningGet")return this.getLearning(op.id,now);
    if(op.op==="source")return this.get(op.id)?.evidence?.sources.find(s=>s.id===op.sourceId)||null;
    if(op.op==="get"){const turn=this.get(op.id);return turn&&!turn.learning?this.visible(turn,now):null;}
    return this.transaction(()=>{
      this.expire(now);const at=new Date(now).toISOString();
      if(op.op==="learningEnqueue"){
        const {input,evidence}=op;
        const check=this.learningCheck(input,now);
        if(check)return check;
        if(evidence.length!==input.paperIds.length || evidence.some((paper,index)=>paper.paperId!==input.paperIds[index]))
          throw Error("Learning evidence does not match selected papers.");
        const conversationId=input.conversationId||randomUUID();
        const rejected=this.practice.queueTutor(input,conversationId,now);
        if(rejected)return rejected;
        this.db.prepare("INSERT OR IGNORE INTO assistant_conversations VALUES (?,?,?,?,?,?)")
          .run(conversationId,"learning",learningTarget(input),evidence[0].title.slice(0,80),at,at);
        this.save({id:input.id,conversationId,status:"queued",answer:"",createdAt:at,updatedAt:at,learning:true,evidence:{input,papers:evidence,sources:[]}});
        return {id:input.id,conversationId};
      }
      if(op.op==="enqueue"){
        const {input,evidence}=op,existing=this.get(input.id);
        if(existing){const c=this.db.prepare("SELECT kind,target_id FROM assistant_conversations WHERE id=?").get(existing.conversationId) as Record<string,string>;
          if(existing.learning||existing.conversationId!==input.conversationId||existing.question!==input.question||existing.selection!==input.selection||c.kind!==input.target.kind||c.target_id!==input.target.id)throw Error("Request identifier is already in use.");return publicTurn(existing);}
        const admission=this.admission(input.conversationId,now);
        if(admission)throw Error(admission.error);
        const c=this.db.prepare("SELECT kind,target_id FROM assistant_conversations WHERE id=?").get(input.conversationId) as Record<string,string>|undefined;
        if(c&&(c.kind!==input.target.kind||c.target_id!==input.target.id))throw Error("Conversation target does not match.");
        this.db.prepare("INSERT OR IGNORE INTO assistant_conversations VALUES (?,?,?,?,?,?)").run(input.conversationId,input.target.kind,input.target.id,input.question.slice(0,80),at,at);
        const turn:StoredAssistantTurn={id:input.id,conversationId:input.conversationId,question:input.question,selection:input.selection,status:"queued",answer:"",createdAt:at,updatedAt:at,evidence:evidence as AssistantEvidence,evidenceDigest:evidence.digest,lessonDigest:evidence.lessonDigest,sources:evidence.sources.map(({excerpt,...source})=>source)};
        this.save(turn);return publicTurn(turn);
      }
      if(op.op==="claim"){
        if(this.db.prepare("SELECT id FROM assistant_turns WHERE status='running'").get())return {request:null};
        const row=this.db.prepare(`SELECT t.id FROM assistant_turns t JOIN assistant_conversations c ON c.id=t.conversation_id
          WHERE t.status='queued' AND (? OR c.kind<>'learning') ORDER BY t.created_at,t.id LIMIT 1`)
          .get(op.capability===learningAiCapability?1:0) as {id:string}|undefined;
        if(!row)return {request:null};const turn=this.get(row.id)!;
        turn.status="running";turn.leaseToken=randomUUID();turn.leaseUntil=new Date(now+45000).toISOString();turn.updatedAt=at;this.save(turn);
        if(turn.learning)return {request:{id:turn.id,leaseToken:turn.leaseToken},context:this.learningContext(turn,now)};
        const history=(this.db.prepare("SELECT data FROM assistant_turns WHERE conversation_id=? AND status='complete' AND created_at<=? ORDER BY created_at DESC,id DESC LIMIT 6").all(turn.conversationId,turn.createdAt) as {data:string}[]).reverse().map(row=>{const t=JSON.parse(row.data) as StoredAssistantTurn;return {question:t.question,selection:t.selection,answer:t.answer.slice(0,8000),evidenceDigest:t.evidenceDigest};});
        return {request:{...publicTurn(turn),leaseToken:turn.leaseToken},context:{...turn.evidence,history,selectedPassage:turn.selection,question:turn.question}};
      }
      const turn=this.get(op.id);if(!turn||!isActiveTurn(turn))return {cancelled:true};
      if(op.op==="cancel" && turn.learning)return {cancelled:true};
      if(op.op==="cancel"){turn.status="cancelled";delete turn.leaseToken;delete turn.leaseUntil;}
      else{
        if(turn.leaseToken!==op.leaseToken)return {cancelled:true};
        if(op.action==="fail"){turn.status="failed";turn.error="The assistant could not finish. Your partial reply is preserved.";}
        else if(op.action==="update"||op.action==="complete"){
          if(typeof op.answer!=="string"||(op.action==="complete"&&!op.answer.trim()))throw Error("Invalid reply.");
          if(turn.learning){
            if(op.answer.length >= (turn.evidence.reply?.length || 0))turn.evidence.reply=op.answer;
          }else if(op.answer.length>=turn.answer.length)turn.answer=op.answer;
          if(op.action==="complete")turn.status="complete";
        }
        if(isActiveTurn(turn))turn.leaseUntil=new Date(now+45000).toISOString();else{delete turn.leaseToken;delete turn.leaseUntil;}
      }
      turn.updatedAt=at;
      if(turn.learning && !isActiveTurn(turn))this.finishLearning(turn,now);
      this.save(turn);return {ok:true};
    });
  }
}
let local:AssistantDatabase|undefined;
export function localAssistantStore(){
  if(!local){
    const file=process.env.AFTERIMAGE_SQLITE_PATH||path.resolve(".data/afterimage.sqlite");
    if(process.env.VERCEL||process.env.AFTERIMAGE_STORAGE==="supabase")throw Error("Durable assistant storage requires SQLite.");
    if(process.env.NODE_ENV==="production"&&(!process.env.AFTERIMAGE_SQLITE_PATH||!path.isAbsolute(file)||!existsSync(file)))throw Error("Assistant storage requires the existing SQLite library.");
    mkdirSync(path.dirname(file),{recursive:true});const db=new DatabaseSync(file);db.exec("PRAGMA journal_mode=WAL");local=new AssistantDatabase(db);
  }return local;
}
export async function assistantStore<T=unknown>(operation:AssistantOperation):Promise<T>{
  const input=assistantOperationSchema.parse(operation);
  return (process.env.AFTERIMAGE_STORAGE==="macserver"?await macserverRequest({action:"assistant",operation:input}):localAssistantStore().execute(input)) as T;
}
