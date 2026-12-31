import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.95.0";
import { resolvePermissionBinding } from "./permissionBinding.ts";

const h={
  "Access-Control-Allow-Origin":"*",
  "Access-Control-Allow-Headers":"authorization,apikey,content-type,x-client-info",
  "Access-Control-Allow-Methods":"POST,OPTIONS",
  "Content-Type":"application/json",
};
const reply=(status:number,data:unknown)=>new Response(JSON.stringify(data),{status,headers:h});
const serverUrl=Deno.env.get("SUPABASE_URL") ?? "";
const serverKey=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
if(!serverUrl||!serverKey) throw new Error("Missing server-side Supabase configuration");
const db=createClient(serverUrl,serverKey,{auth:{autoRefreshToken:false,persistSession:false}});

type Permission={
  id:string; label:string; description:string; label_key:string|null; group_id:string; endpoint:string; method:string;
  parent_permission_id:string|null;
  service_name:string; access_label:string; status:"Active"|"Inactive"; is_custom:boolean;
  created_at:string;updated_at:string;
};
type Role={
  id:string;name:string;description:string;level:string;status:"Active"|"Inactive";
  is_system_role:boolean;created_at:string;updated_at:string;
};
type Input={
  action:string; id?:string;name?:string;description?:string;level?:string;
  status?:string;permission_ids?:string[];role_ids?:string[];user_id?:string;
  label?:string;group_id?:string;endpoint?:string;method?:string;parent_permission_id?:string;request_id?:string;
  service_name?:string;access_label?:string;expected_updated_at?:string;
};

const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const code=/^[a-z][a-z0-9_-]{1,100}$/;
const groups=new Set(["home","meetings","agenda-documents","decisions-followup","governance-org","archive-reports","administration"]);
const methods=new Set(["GET","POST","PUT","PATCH","DELETE"]);
const access=new Set(["PUBLIC","AUTH","AUTHORIZE"]);
const statuses=new Set(["Active","Inactive"]);
const validRevision=(value:unknown):value is string=>typeof value==="string"&&value.length<=64&&/[T ]/.test(value)&&Number.isFinite(Date.parse(value));
const safeErr=(error:unknown)=>error instanceof Error?error.message:"Action failed";
async function audit(actor:string,subject:string|null,action:string,details:Record<string,unknown>={}){
  const {error}=await db.from("user_admin_audit").insert({
    actor_id:actor,subject_id:subject,action,details:{scope:"platform",...details},
  });
  if(error) console.error("RBAC audit failure",error.message);
}
function validatePermission(input:Input):string|null{
  if(!input.id || !code.test(input.id))return "Permission ID must use letters, numbers, - or _";
  if(!input.label?.trim() || input.label.trim().length>150)return "Permission name is required";
  if((input.description??"").length>1000)return "Permission description is too long";
  if(!input.group_id || !groups.has(input.group_id))return "Invalid permission group";
  if(!input.endpoint?.startsWith("/api/v1/") || input.endpoint.length>255)return "Endpoint must start with /api/v1/";
  if(!input.method || !methods.has(input.method))return "Invalid HTTP method";
  if(!input.access_label || !access.has(input.access_label))return "Invalid access type";
  if(!input.status || !statuses.has(input.status))return "Invalid permission status";
  if((input.service_name??"").length>150)return "Service name is too long";
  return null;
}
Deno.serve(async req=>{
 if(req.method==="OPTIONS")return new Response(null,{status:204,headers:h});
 if(req.method!=="POST")return reply(405,{error:"POST required"});
 try{
  const bearer=req.headers.get("Authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
  if(!bearer)return reply(401,{error:"Sign in required"});
  const {data:auth,error:authError}=await db.auth.getUser(bearer);
  if(authError||!auth.user)return reply(401,{error:"Invalid session"});
  const user=auth.user;
  const {data:profile,error:profileError}=await db.from("user_profiles")
   .select("user_id,account_role,account_status").eq("user_id",user.id).maybeSingle();
  if(profileError){
   console.error("RBAC profile lookup failed", profileError.code);
   return reply(503,{error:"Unable to verify account access. Please retry."});
  }
  if(!profile)return reply(403,{error:"Account profile is not configured"});
  if(profile.account_status!=="active")return reply(403,{error:"Account is not active"});
  const isAdmin=profile.account_role==="super_admin";
  const raw=await req.text();
  if(raw.length>25000)return reply(413,{error:"Request too large"});
  let input:Input;
  try{input=JSON.parse(raw) as Input;}catch{return reply(400,{error:"Invalid JSON"});}
  if(!input || typeof input.action!=="string")return reply(400,{error:"Action required"});

  if(input.action==="snapshot"){
   const [rolesResult,permissionsResult,grantsResult,assignmentsResult]=await Promise.all([
    db.from("convay_roles").select("*").order("created_at",{ascending:true}),
    db.from("convay_permissions").select("*").order("created_at",{ascending:true}),
    db.from("convay_role_permissions").select("role_id,permission_id"),
    db.from("convay_user_roles").select("user_id,role_id"),
   ]);
   if(rolesResult.error||permissionsResult.error||grantsResult.error||assignmentsResult.error)
    return reply(500,{error:"Unable to load authorization state"});
   const roles=(rolesResult.data??[]) as Role[];
   const permissions=(permissionsResult.data??[]) as Permission[];
   const grants=grantsResult.data??[];
   const assignments=assignmentsResult.data??[];
   const userRoles=assignments.filter(x=>x.user_id===user.id).map(x=>x.role_id);
   const activeRoles=new Set(roles.filter(r=>r.status==="Active"&&userRoles.includes(r.id)).map(r=>r.id));
   const activeCodes=new Set(grants.filter(g=>activeRoles.has(g.role_id)).map(g=>g.permission_id));
   const permissionById=new Map(permissions.map(p=>[p.id,p]));
   const effective=[...new Set(permissions
    .filter(p=>p.status==="Active"&&(!p.parent_permission_id||permissionById.get(p.parent_permission_id)?.status==="Active"))
    .filter(p=>isAdmin||activeCodes.has(p.id))
    .map(p=>p.parent_permission_id??p.id))];
   if(!isAdmin)return reply(200,{is_super_admin:false,effective_permissions:effective,user_role_ids:userRoles});
   const assignedCount=new Map<string,number>();
   for(const a of assignments)assignedCount.set(a.role_id,(assignedCount.get(a.role_id)??0)+1);
   return reply(200,{
    is_super_admin:true,effective_permissions:effective,user_role_ids:userRoles,
    roles:roles.map(r=>({...r,permission_ids:grants.filter(g=>g.role_id===r.id).map(g=>g.permission_id),
     users_count:assignedCount.get(r.id)??0})),
    permissions,
    user_assignments:assignments,
   });
  }

  // All mutations require the same single server-verified Super Admin.
  if(!isAdmin)return reply(403,{error:"Only the Super Admin may modify access"});
  if(input.action==="role_save"){
   if(input.request_id!==undefined && (typeof input.request_id!=="string"||!uuid.test(input.request_id)))
    return reply(400,{error:"Invalid request correlation ID"});
   const correlationId=input.request_id??crypto.randomUUID();
   if(!input.name?.trim() || input.name.trim().length>100)
    return reply(400,{error:"Role name is required"});
   if(input.id && !uuid.test(input.id))return reply(400,{error:"Invalid role ID"});
   if(input.id && !validRevision(input.expected_updated_at))return reply(400,{error:"Refresh the role before saving"});
   if(!input.id && input.expected_updated_at!==undefined)return reply(400,{error:"New roles cannot carry a revision"});
   if(!statuses.has(input.status??""))return reply(400,{error:"Invalid status"});
   if(!Array.isArray(input.permission_ids)||input.permission_ids.length>1000||
     input.permission_ids.some(code=>typeof code!=="string"))
    return reply(400,{error:"Invalid permission selection"});
   const {data,error}=await db.rpc("convay_access_role_save",{
    p_actor:user.id,p_id:input.id??null,p_name:input.name,p_description:input.description??"",
    p_level:input.level??"Custom",p_status:input.status,p_permissions:input.permission_ids,
    p_request_id:correlationId,p_expected_updated_at:input.expected_updated_at??null,
   });
   if(error)return reply(409,{error:error.message});
   return reply(200,{id:data});
  }
  if(input.action==="role_delete"){
   if(input.request_id!==undefined && (typeof input.request_id!=="string"||!uuid.test(input.request_id)))
    return reply(400,{error:"Invalid request correlation ID"});
   const correlationId=input.request_id??crypto.randomUUID();
   if(!input.id||!uuid.test(input.id))return reply(400,{error:"Invalid role ID"});
   if(!validRevision(input.expected_updated_at))return reply(400,{error:"Refresh the role before deleting"});
   const {error}=await db.rpc("convay_access_role_delete",{
    p_actor:user.id,p_id:input.id,p_request_id:correlationId,p_expected_updated_at:input.expected_updated_at,
   });
   if(error)return reply(409,{error:error.message});
   return reply(200,{ok:true});
  }
  if(input.action==="permission_create"||input.action==="permission_update"){
   const issue=validatePermission(input);
   if(issue)return reply(400,{error:issue});
   if(input.request_id!==undefined && (typeof input.request_id!=="string"||!uuid.test(input.request_id)))
    return reply(400,{error:"Invalid request correlation ID"});
   const correlationId=input.request_id??crypto.randomUUID();
   let original:Permission|null=null;
   if(input.action==="permission_update"&&!validRevision(input.expected_updated_at))
    return reply(400,{error:"Refresh the permission before saving"});
   if(input.action==="permission_create"&&input.expected_updated_at!==undefined)
    return reply(400,{error:"New permissions cannot carry a revision"});
   if(input.action==="permission_update"){
    const {data,error:readError}=await db.from("convay_permissions").select("*")
      .eq("id",input.id).maybeSingle();
    if(readError)return reply(503,{error:"Unable to verify the existing permission"});
    if(!data)return reply(404,{error:"Permission not found"});
    original=data as Permission;
    if(!original.is_custom && (
      input.parent_permission_id!==undefined ||
      input.endpoint!==original.endpoint || input.method!==original.method ||
      input.access_label!==original.access_label || input.status!==original.status
    ))return reply(403,{error:"Base permission handler and lifecycle controls are read-only"});
   }
   const custom=input.action==="permission_create"||original?.is_custom===true;
   let binding:Permission|null=null;
   if(custom){
    if(!input.parent_permission_id||!code.test(input.parent_permission_id))
     return reply(400,{error:"Select a known secured Base operation"});
    const {data,error:bindingError}=await db.from("convay_permissions").select("*")
      .eq("id",input.parent_permission_id).eq("is_custom",false).maybeSingle();
    if(bindingError)return reply(503,{error:"Unable to verify the secured operation"});
    if(!data)return reply(400,{error:"Secured operation was not found"});
    binding=data as Permission;
    const resolved=resolvePermissionBinding({
     endpoint:input.endpoint!,method:input.method!,access_label:input.access_label!,
     permission_status:input.status as "Active"|"Inactive",
    },binding);
    if(!resolved.ok)return reply(resolved.status,{error:resolved.error});
   }
   const value={
    label:input.label!.trim(),group_id:input.group_id!,
    description:input.description?.trim()??original?.description??"",
    parent_permission_id:custom?binding!.id:null,
    endpoint:custom?binding!.endpoint:input.endpoint!,method:custom?binding!.method:input.method!,
    service_name:input.service_name?.trim()??"",access_label:custom?binding!.access_label:input.access_label!,
    status:input.status!,updated_at:new Date().toISOString(),
   };
   const {data,error}=await db.rpc("convay_access_permission_mutate",{
    p_actor:user.id,p_action:input.action,p_id:input.id!,p_label:value.label,
    p_description:value.description,p_group_id:value.group_id,p_service_name:value.service_name,
    p_status:value.status,p_parent_permission_id:value.parent_permission_id,
    p_request_id:correlationId,p_expected_updated_at:input.expected_updated_at??null,
   });
   if(error)return reply(409,{error:error.message});
   return reply(200,{id:data});
  }
  if(input.action==="permission_delete"){
   if(!input.id||!code.test(input.id))return reply(400,{error:"Invalid permission ID"});
   if(!validRevision(input.expected_updated_at))return reply(400,{error:"Refresh the permission before deleting"});
   if(input.request_id!==undefined && (typeof input.request_id!=="string"||!uuid.test(input.request_id)))
    return reply(400,{error:"Invalid request correlation ID"});
   const {error}=await db.rpc("convay_access_permission_mutate",{
    p_actor:user.id,p_action:"permission_delete",p_id:input.id,
    p_request_id:input.request_id??crypto.randomUUID(),p_expected_updated_at:input.expected_updated_at,
   });
   if(error)return reply(409,{error:error.message});
   return reply(200,{ok:true});
  }
  if(input.action==="assign_roles"){
   if(!input.user_id||!uuid.test(input.user_id))return reply(400,{error:"Invalid user ID"});
   if(!Array.isArray(input.role_ids)||input.role_ids.length>100 ||
     input.role_ids.some(x=>typeof x!=="string"||!uuid.test(x)))
    return reply(400,{error:"Invalid role identifiers"});
   const {error}=await db.rpc("convay_assign_roles",{
    p_user:input.user_id,p_roles:input.role_ids,
   });
   if(error)return reply(409,{error:error.message});
   await audit(user.id,input.user_id,"user_roles_changed",{role_ids:input.role_ids});
   return reply(200,{ok:true});
  }
  return reply(400,{error:"Unsupported action"});
 }catch(error){
  console.error("RBAC request failed",safeErr(error));
  return reply(500,{error:"Unable to process authorization operation"});
 }
});
