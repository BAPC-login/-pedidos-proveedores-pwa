import {assertSessionLifetime} from './session-policy-v87.js';
import {
  HttpError,
  ROLES,
  assertMinimumRole,
  hashRequestIp,
  monthKey,
  normalizeEmail,
  nowIso,
  optionalText,
  parseBearer,
  planFor,
  randomToken,
  readJson,
  requireText,
  sha256,
  slugify,
  uuid
} from './core.js';
import {hashPassword, verifyPassword} from './password.js';

export function requiredQaSlug(env,email){return String(env.ENVIRONMENT||'production').trim().toLowerCase()==='development'&&String(email||'').trim().toLowerCase()==='e2e@nuvasto.dev'?'nuvasto-qa':null;}
const SESSION_TOUCH_INTERVAL_MS=10*60*1000;
function safeJson(value, fallback) {try { return JSON.parse(value || ''); } catch { return fallback; }}
function normalizedProfile(raw = {}, previous = {}) {return {jobTitle: optionalText(raw.jobTitle ?? previous.jobTitle, {max: 120}) || '',phone: optionalText(raw.phone ?? previous.phone, {max: 80}) || '',signatureName: optionalText(raw.signatureName ?? previous.signatureName, {max: 160}) || ''};}
function publicUser(row) {return {id: row.user_id || row.id,email: row.email,displayName: row.display_name,profile: safeJson(row.profile_json, {}),active: Boolean(row.user_active ?? row.active),role: row.role,organizationId: row.org_id,organizationName: row.org_name,organizationSlug: row.org_slug,plan: row.plan,membershipId: row.membership_id,locationScope: safeJson(row.location_scope, [])};}
async function validateLocationScope(env, actor, requested, role) {
  if (role === ROLES.OWNER) return ['*'];
  const values = [...new Set((Array.isArray(requested) ? requested : []).map(String).filter(Boolean))];
  if (values.includes('*')) throw new HttpError(403, 'Solo el owner puede acceder a todos los locales', 'owner_scope_required');
  if (!values.length) throw new HttpError(400, 'Selecciona al menos un local para este usuario', 'location_scope_required');
  for (const locationId of values) {const location = await env.DB.prepare('SELECT id FROM locations WHERE id = ? AND org_id = ? AND active = 1').bind(locationId, actor.orgId).first();if (!location) throw new HttpError(400, 'Uno de los locales seleccionados no es válido', 'invalid_location_scope');}
  return values;
}
async function createSession(env, request, {userId, orgId}) {
  const token = randomToken(36),tokenHash = await sha256(token),ipHash = await hashRequestIp(request,env),createdAt=nowIso();
  const session = {id: uuid(),userId,orgId,tokenHash,userAgent: String(request.headers.get('User-Agent') || '').slice(0, 300),ipHash,createdAt};
  await env.DB.prepare(`INSERT INTO sessions (id, user_id, org_id, token_hash, user_agent, ip_hash, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).bind(session.id, userId, orgId, tokenHash, session.userAgent, ipHash, createdAt, createdAt).run();
  return {token, sessionId: session.id};
}
export async function writeAudit(env, actor, request, action, entityType, entityId = '', metadata = {}) {
  try {const ipHash = await hashRequestIp(request,env);await env.DB.prepare(`INSERT INTO audit_logs (id, org_id, actor_user_id, actor_email, action, entity_type, entity_id, metadata_json, ip_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(uuid(), actor?.orgId || null, actor?.userId || null, actor?.email || '', action,entityType, entityId || '', JSON.stringify(metadata || {}), ipHash, nowIso()).run();}
  catch (error) {console.error('audit_failed', action, error);}
}

export async function authenticate(request, env, {optional = false} = {}) {
  const token = parseBearer(request);
  if (!token) {if (optional) return null;throw new HttpError(401, 'Debes iniciar sesión', 'unauthorized');}
  const tokenHash = await sha256(token);
  const row = await env.DB.prepare(`
    SELECT s.id AS session_id,s.user_id,s.org_id,s.created_at AS session_created_at,s.last_seen_at,
      u.email,u.display_name,u.profile_json,u.active AS user_active,
      m.id AS membership_id,m.role,m.location_scope,m.active AS membership_active,
      o.name AS org_name,o.slug AS org_slug,o.plan,o.status AS org_status,
      CASE WHEN po.user_id IS NOT NULL THEN 1 ELSE 0 END AS is_platform_owner
    FROM sessions s
    JOIN users u ON u.id=s.user_id
    JOIN memberships m ON m.user_id=s.user_id AND m.org_id=s.org_id
    JOIN organizations o ON o.id=s.org_id
    LEFT JOIN platform_owners po ON po.user_id=s.user_id
    WHERE s.token_hash=? AND s.revoked_at IS NULL AND u.active=1 AND m.active=1 AND o.status='active'
    LIMIT 1
  `).bind(tokenHash).first();
  if (!row) throw new HttpError(401, 'La sesión fue revocada o no es válida', 'session_revoked');
  const qaSlug=requiredQaSlug(env,row.email);if(qaSlug&&row.org_slug!==qaSlug)throw new HttpError(401,'Sesión QA fuera del entorno autorizado','qa_scope_mismatch');
  await assertSessionLifetime(env,row);
  const lastSeenMs=Date.parse(String(row.last_seen_at||row.session_created_at||''))||0,nowMs=Date.now();
  if(nowMs-lastSeenMs>=SESSION_TOUCH_INTERVAL_MS){const stamp=new Date(nowMs).toISOString();await env.DB.prepare('UPDATE sessions SET last_seen_at=? WHERE id=? AND revoked_at IS NULL AND COALESCE(last_seen_at,created_at)<?').bind(stamp,row.session_id,stamp).run().catch(error=>console.warn('session_touch_failed',error?.code||'storage_error'))}
  return {sessionId: row.session_id,userId: row.user_id,orgId: row.org_id,email: row.email,displayName: row.display_name,profile: safeJson(row.profile_json, {}),role: row.role,locationScope: safeJson(row.location_scope, []),organization: {id: row.org_id, name: row.org_name, slug: row.org_slug, plan: row.plan},isPlatformOwner: Boolean(row.is_platform_owner)};
}

export async function bootstrap(request, env) {
  const configured = String(env.BOOTSTRAP_ADMIN_TOKEN || ''),provided = String(request.headers.get('X-Bootstrap-Token') || '');
  if (!configured || provided !== configured) throw new HttpError(403, 'Token de inicialización inválido', 'invalid_bootstrap_token');
  const current = await env.DB.prepare('SELECT COUNT(*) AS total FROM users').first();
  if (Number(current?.total) > 0) throw new HttpError(409, 'La plataforma ya fue inicializada', 'already_bootstrapped');
  const body = await readJson(request),organizationName = requireText(body.organizationName, 'Nombre de la empresa', {max: 120}),locationName = requireText(body.locationName || 'Casa matriz', 'Nombre del local', {max: 120}),displayName = requireText(body.displayName, 'Nombre del usuario', {max: 120}),profile = normalizedProfile(body.profile || {}),email = normalizeEmail(body.email),passwordData = await hashPassword(String(body.password || '')),timestamp = nowIso(),orgId = uuid(),locationId = uuid(),userId = uuid(),membershipId = uuid(),slug = slugify(body.organizationSlug || organizationName);
  const statements = [
    env.DB.prepare(`INSERT INTO organizations (id, name, slug, plan, status, created_at, updated_at) VALUES (?, ?, ?, 'free', 'active', ?, ?)`).bind(orgId, organizationName, slug, timestamp, timestamp),
    env.DB.prepare(`INSERT INTO locations (id, org_id, name, code, timezone, active, created_at, updated_at) VALUES (?, ?, ?, ?, 'America/Santiago', 1, ?, ?)`).bind(locationId, orgId, locationName, 'PRINCIPAL', timestamp, timestamp),
    env.DB.prepare(`INSERT INTO users (id, email, display_name, profile_json, password_salt, password_hash, password_algorithm, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`).bind(userId, email, displayName, JSON.stringify(profile), passwordData.salt, passwordData.hash, passwordData.algorithm, timestamp, timestamp),
    env.DB.prepare(`INSERT INTO memberships (id, org_id, user_id, role, location_scope, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)`).bind(membershipId, orgId, userId, ROLES.OWNER, JSON.stringify(['*']), timestamp, timestamp),
    env.DB.prepare('INSERT INTO platform_owners (user_id, created_at) VALUES (?, ?)').bind(userId, timestamp)
  ];
  ['Bebidas sin alcohol','Cervezas','Vinos','Espumantes','Pisco','Ron','Vodka','Gin','Whisky','Tequila','Licores','Insumos','Abarrotes','Otros'].forEach((name, index) => statements.push(env.DB.prepare(`INSERT INTO categories (id, org_id, name, sort_order, active, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)`).bind(uuid(), orgId, name, index, timestamp, timestamp)));
  await env.DB.batch(statements);
  const session = await createSession(env, request, {userId, orgId}),actor = {userId, orgId, email, role: ROLES.OWNER};await writeAudit(env, actor, request, 'platform.bootstrap', 'organization', orgId, {locationId});
  return {token: session.token,sessionId: session.sessionId,user: {id: userId, email, displayName, profile, role: ROLES.OWNER,organizationId: orgId, organizationName, organizationSlug: slug,plan: 'free', locationScope: ['*']}};
}

export async function login(request, env) {
  const body = await readJson(request),email = normalizeEmail(body.email),qaSlug=requiredQaSlug(env,email);
  const row = await env.DB.prepare(`SELECT u.id AS user_id,u.email,u.display_name,u.profile_json,u.password_salt,u.password_hash,u.active AS user_active,m.id AS membership_id,m.org_id,m.role,m.location_scope,m.active AS membership_active,o.name AS org_name,o.slug AS org_slug,o.plan,o.status AS org_status FROM users u JOIN memberships m ON m.user_id=u.id JOIN organizations o ON o.id=m.org_id WHERE u.email=? AND u.active=1 AND m.active=1 AND o.status='active' AND (? IS NULL OR o.slug=?) ORDER BY o.created_at ASC,CASE m.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END LIMIT 1`).bind(email,qaSlug,qaSlug).first();
  if (!row || !await verifyPassword(String(body.password || ''), row.password_salt, row.password_hash)) {await writeAudit(env, null, request, 'auth.login_failed', 'user', '', {email});throw new HttpError(401, 'Correo o contraseña incorrectos', 'invalid_credentials');}
  const session = await createSession(env, request, {userId: row.user_id, orgId: row.org_id}),actor = {userId: row.user_id, orgId: row.org_id, email: row.email, role: row.role};await writeAudit(env, actor, request, 'auth.login', 'session', session.sessionId);return {token: session.token, sessionId: session.sessionId, user: publicUser(row)};
}
export async function logout(request, env, actor) {await env.DB.prepare('UPDATE sessions SET revoked_at=? WHERE id=?').bind(nowIso(), actor.sessionId).run();await writeAudit(env, actor, request, 'auth.logout', 'session', actor.sessionId);return {revoked: true};}
export async function me(env, actor) {const usageMonth = monthKey(),usageRows = await env.DB.prepare(`SELECT metric, quantity FROM usage_counters WHERE org_id=? AND month_key=?`).bind(actor.orgId, usageMonth).all(),usage = Object.fromEntries((usageRows.results || []).map(row => [row.metric, Number(row.quantity)])),limits = planFor(actor.organization.plan);return {user: {id: actor.userId,email: actor.email,displayName: actor.displayName,profile: actor.profile || {},role: actor.role,locationScope: actor.locationScope,isPlatformOwner: Boolean(actor.isPlatformOwner)},organization: actor.organization,plan: {name: actor.organization.plan, limits, usage}};}

export async function listUsers(env, actor) {
  assertMinimumRole(actor.role, ROLES.ADMIN);
  const result = await env.DB.prepare(`SELECT u.id,u.email,u.display_name,u.profile_json,u.active,m.id AS membership_id,m.role,m.location_scope,m.active AS membership_active,COUNT(CASE WHEN s.revoked_at IS NULL THEN 1 END) AS active_sessions,MAX(s.last_seen_at) AS last_seen_at,MAX(CASE WHEN po.user_id IS NOT NULL THEN 1 ELSE 0 END) AS is_platform_owner FROM memberships m JOIN users u ON u.id=m.user_id LEFT JOIN sessions s ON s.user_id=u.id AND s.org_id=m.org_id LEFT JOIN platform_owners po ON po.user_id=u.id WHERE m.org_id=? GROUP BY u.id,m.id ORDER BY m.active DESC,u.display_name COLLATE NOCASE`).bind(actor.orgId).all();
  return (result.results || []).map(row => ({id: row.id,membershipId: row.membership_id,email: row.email,displayName: row.display_name,profile: safeJson(row.profile_json, {}),role: row.role,isPlatformOwner: Boolean(row.is_platform_owner),active: Boolean(row.active && row.membership_active),locationScope: safeJson(row.location_scope, []),activeSessions: Number(row.active_sessions || 0),lastSeenAt: row.last_seen_at || null}));
}

export async function createUser(request, env, actor) {
  assertMinimumRole(actor.role, ROLES.ADMIN);const body = await readJson(request),limits = planFor(actor.organization.plan),count = await env.DB.prepare('SELECT COUNT(*) AS total FROM memberships WHERE org_id=? AND active=1').bind(actor.orgId).first();if (Number(count?.total) >= limits.users) throw new HttpError(402, `El plan ${actor.organization.plan} permite hasta ${limits.users} usuarios activos`, 'plan_limit');
  const email = normalizeEmail(body.email),displayName = requireText(body.displayName, 'Nombre', {max: 120}),profile = normalizedProfile(body.profile || {}),role = String(body.role || ROLES.READONLY);if (!Object.values(ROLES).includes(role)) throw new HttpError(400, 'Rol inválido', 'invalid_role');if (role === ROLES.OWNER && actor.role !== ROLES.OWNER) throw new HttpError(403, 'Solo el propietario puede crear otro propietario', 'forbidden');const locationScope = await validateLocationScope(env, actor, body.locationScope, role),existing = await env.DB.prepare('SELECT id,display_name,profile_json,active FROM users WHERE email=?').bind(email).first(),timestamp = nowIso();let userId = existing?.id;const statements = [];
  if (!userId) {const passwordData = await hashPassword(String(body.password || ''));userId = uuid();statements.push(env.DB.prepare(`INSERT INTO users (id, email, display_name, profile_json, password_salt, password_hash, password_algorithm, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`).bind(userId, email, displayName, JSON.stringify(profile), passwordData.salt, passwordData.hash, passwordData.algorithm, timestamp, timestamp));}
  else if(!Number(existing.active))throw new HttpError(403,'La identidad está deshabilitada; contacta al administrador de plataforma','identity_disabled');
  const duplicate = await env.DB.prepare('SELECT id FROM memberships WHERE org_id=? AND user_id=?').bind(actor.orgId, userId).first();if (duplicate) throw new HttpError(409, 'El usuario ya pertenece a esta organización', 'duplicate_membership');const membershipId = uuid();statements.push(env.DB.prepare(`INSERT INTO memberships (id, org_id, user_id, role, location_scope, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)`).bind(membershipId, actor.orgId, userId, role, JSON.stringify(locationScope), timestamp, timestamp));await env.DB.batch(statements);await writeAudit(env, actor, request, 'user.create', 'user', userId, {role, email, jobTitle: profile.jobTitle});return {id: userId, membershipId, email, displayName:existing?.display_name||displayName, profile:existing?safeJson(existing.profile_json,{}):profile, role, locationScope, active: true};
}

export async function updateUser(request, env, actor, userId) {
  assertMinimumRole(actor.role, ROLES.ADMIN);const body = await readJson(request),membership = await env.DB.prepare(`SELECT m.id,m.role,m.active,m.location_scope,u.email,CASE WHEN po.user_id IS NOT NULL THEN 1 ELSE 0 END AS is_platform_owner FROM memberships m JOIN users u ON u.id=m.user_id LEFT JOIN platform_owners po ON po.user_id=u.id WHERE m.org_id=? AND m.user_id=?`).bind(actor.orgId, userId).first();if (!membership) throw new HttpError(404, 'Usuario no encontrado', 'not_found');if (userId === actor.userId && body.active === false) throw new HttpError(409, 'No puedes revocar tu propia cuenta', 'self_revoke_forbidden');
  if (membership.role === ROLES.OWNER) {const triesToChangeRole = body.role !== undefined && String(body.role) !== ROLES.OWNER,triesToDeactivate = body.active === false;if (triesToChangeRole || triesToDeactivate) throw new HttpError(403, 'La cuenta propietaria está protegida y no puede ser revocada ni degradada', 'owner_protected');}
  const role = body.role === undefined ? membership.role : String(body.role);if (!Object.values(ROLES).includes(role)) throw new HttpError(400, 'Rol inválido', 'invalid_role');if (role === ROLES.OWNER && actor.role !== ROLES.OWNER) throw new HttpError(403, 'Solo el propietario puede asignar ese rol', 'forbidden');const active = body.active === undefined ? Number(membership.active) : (body.active ? 1 : 0),requestedScope = body.locationScope === undefined ? safeJson(membership.location_scope, []) : body.locationScope,locationScope = await validateLocationScope(env, actor, requestedScope, role);await env.DB.prepare(`UPDATE memberships SET role=?,location_scope=?,active=?,updated_at=? WHERE org_id=? AND user_id=?`).bind(role, JSON.stringify(locationScope), active, nowIso(), actor.orgId, userId).run();if (!active) await env.DB.prepare('UPDATE sessions SET revoked_at=? WHERE org_id=? AND user_id=? AND revoked_at IS NULL').bind(nowIso(), actor.orgId, userId).run();await writeAudit(env, actor, request, active ? 'user.update' : 'user.revoke', 'user', userId, {role, active: Boolean(active)});return {id: userId, email: membership.email, role, active: Boolean(active), locationScope};
}

// Tenant administrators may manage memberships, not shared global identity.
// Preserve administration of exclusively local users, with the scope guard
// evaluated in the write itself to prevent a concurrent membership race.
function identityWriteGuard(actor,userId){
 if(actor.userId===userId)return {sql:'',args:[]};
 assertMinimumRole(actor.role,ROLES.ADMIN);
 return {sql:" AND NOT EXISTS(SELECT 1 FROM memberships other WHERE other.user_id=users.id AND other.org_id<>?) AND NOT EXISTS(SELECT 1 FROM platform_owners po WHERE po.user_id=users.id) AND EXISTS(SELECT 1 FROM memberships own WHERE own.user_id=users.id AND own.org_id=? AND own.active=1 AND own.role<>'owner')",args:[actor.orgId,actor.orgId]};
}
function requireIdentityChange(result){if(Number(result?.meta?.changes||0)!==1)throw new HttpError(403,'Esta identidad debe ser gestionada por su titular','identity_authority_required')}
export async function updateUserProfile(request, env, actor, userId) {
  const guard=identityWriteGuard(actor,userId);
  const target=await env.DB.prepare(`SELECT u.id,u.email,u.display_name,u.profile_json FROM users u JOIN memberships m ON m.user_id=u.id WHERE u.id=? AND m.org_id=? AND m.active=1`).bind(userId,actor.orgId).first();
  if(!target)throw new HttpError(404,'Usuario no encontrado','not_found');
  const body=await readJson(request),displayName=body.displayName===undefined?target.display_name:requireText(body.displayName,'Nombre',{max:120}),profile=normalizedProfile(body.profile||{},safeJson(target.profile_json,{}));
  const result=await env.DB.prepare('UPDATE users SET display_name=?,profile_json=?,updated_at=? WHERE id=?'+guard.sql).bind(displayName,JSON.stringify(profile),nowIso(),userId,...guard.args).run();
  requireIdentityChange(result);
  await writeAudit(env,actor,request,'user.profile_update','user',userId,{jobTitle:profile.jobTitle});
  return {id:userId,email:target.email,displayName,profile};
}
export async function resetPassword(request, env, actor, userId) {
  const guard=identityWriteGuard(actor,userId),body=await readJson(request);
  const membership=await env.DB.prepare('SELECT role FROM memberships WHERE org_id=? AND user_id=? AND active=1').bind(actor.orgId,userId).first();
  if(!membership)throw new HttpError(404,'Usuario no encontrado','not_found');
  if(membership.role===ROLES.OWNER&&userId!==actor.userId)throw new HttpError(403,'La contraseña del propietario solo puede ser cambiada por el propio propietario','owner_protected');
  const result=await hashPassword(String(body.password||'')),timestamp=nowIso();
  // Both statements execute atomically; revoke only if this exact credential
  // update succeeded. All organizations must observe credential rotation.
  const changed=await env.DB.batch([
    env.DB.prepare('UPDATE users SET password_salt=?,password_hash=?,password_algorithm=?,updated_at=? WHERE id=?'+guard.sql).bind(result.salt,result.hash,result.algorithm,timestamp,userId,...guard.args),
    env.DB.prepare('UPDATE sessions SET revoked_at=? WHERE user_id=? AND revoked_at IS NULL AND EXISTS(SELECT 1 FROM users WHERE id=? AND password_salt=? AND password_hash=?)').bind(timestamp,userId,userId,result.salt,result.hash)
  ]);
  requireIdentityChange(changed[0]);
  await writeAudit(env,actor,request,'user.password_reset','user',userId);
  return {reset:true,sessionsRevoked:true};
}

export async function listSessions(env, actor) {
  const result = await env.DB.prepare(`SELECT s.id,s.user_id,s.user_agent,s.created_at,s.last_seen_at,s.revoked_at,u.email,u.display_name,m.role FROM sessions s JOIN users u ON u.id=s.user_id JOIN memberships m ON m.user_id=s.user_id AND m.org_id=s.org_id WHERE s.org_id=? AND (? IN ('owner','admin') OR s.user_id=?) ORDER BY s.created_at DESC LIMIT 200`).bind(actor.orgId, actor.role, actor.userId).all();return (result.results || []).map(row => ({id: row.id,userId: row.user_id,email: row.email,displayName: row.display_name,role: row.role,userAgent: row.user_agent,createdAt: row.created_at,lastSeenAt: row.last_seen_at,revokedAt: row.revoked_at,current: row.id === actor.sessionId}));
}
export async function revokeSession(request, env, actor, sessionId) {
  const session = await env.DB.prepare(`SELECT s.id,s.user_id,m.role FROM sessions s JOIN memberships m ON m.user_id=s.user_id AND m.org_id=s.org_id WHERE s.id=? AND s.org_id=?`).bind(sessionId, actor.orgId).first();if (!session) throw new HttpError(404, 'Sesión no encontrada', 'not_found');if (session.user_id !== actor.userId) {assertMinimumRole(actor.role, ROLES.ADMIN);if (session.role === ROLES.OWNER) throw new HttpError(403, 'Las sesiones del propietario están protegidas', 'owner_protected');}await env.DB.prepare('UPDATE sessions SET revoked_at=? WHERE id=?').bind(nowIso(), sessionId).run();await writeAudit(env, actor, request, 'session.revoke', 'session', sessionId, {userId: session.user_id});return {revoked: true};
}
