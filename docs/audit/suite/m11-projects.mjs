// M11 — Projects & undertakings audit
// project CRUD → bootstrap feed → the undertakings table renders from it →
// project applications.
import {AUDIT, DB_AUDIT, req, login, sql, sqlRows, count, Report, extractFn, REPO } from './lib.mjs';
import { readFileSync } from 'fs';
import vm from 'vm';

const r = new Report('m11-projects');

async function main() {
  const sd = await login(AUDIT, 'sd@solis.local');
  const zk = await login(AUDIT, 'zk@solis.local');
  const os = await login(AUDIT, 'os@solis.local');

  // ── 1. listing and creation ───────────────────────────────────────────
  const anon = await req(AUDIT, 'GET', '/projects');
  r.check('anonymous project listing -> 401', anon.status === 401, anon);
  const list = await req(AUDIT, 'GET', '/projects', zk);
  r.check('a member can list projects', list.status === 200 && Array.isArray(list.j), list);
  r.check('a member of no circle cannot create a project -> 403',
    (await req(AUDIT, 'POST', '/projects', os, { id: 'audit-m11-forbidden', title: 'x' })).status === 403);

  const create = await req(AUDIT, 'POST', '/projects', zk, {
    id: 'audit-m11-project', title: 'Audit M11 Project', lead: 'Zanele Khumalo',
    progress: 25, role: 'Contributor', domains: ['Space Law']
  });
  r.check('a member can create a project -> 200/201', create.status === 200 || create.status === 201, create);
  const row = sqlRows(DB_AUDIT, "SELECT id,title,lead,progress,role FROM projects WHERE id='audit-m11-project';")[0];
  r.check('the project is stored with its progress', row && Number(row.progress) === 25 && row.lead === 'Zanele Khumalo', row);
  const pdRows = sqlRows(DB_AUDIT, "SELECT domain FROM project_domains WHERE project_id='audit-m11-project';");
  r.check('the project domains are persisted', pdRows.length === 1 && pdRows[0].domain === 'Space Law', pdRows);

  const patch = await req(AUDIT, 'PATCH', '/projects/audit-m11-project', zk, { progress: 80 });
  r.check('a project can be updated -> 200', patch.status === 200, patch);
  const row2 = sqlRows(DB_AUDIT, "SELECT progress FROM projects WHERE id='audit-m11-project';")[0];
  r.check('the progress change is persisted', row2 && Number(row2.progress) === 80, row2);

  // ── 2. the bootstrap feed the undertakings view renders ───────────────
  const bs = await req(AUDIT, 'GET', '/bootstrap', zk);
  const inFeed = (bs.j.projects || []).some(p => p.id === 'audit-m11-project');
  r.check('the project appears in the bootstrap feed', inFeed, (bs.j.projects || []).map(p => p.id));
  const bsProj = (bs.j.projects || []).find(p => p.id === 'audit-m11-project');
  r.check('the project domains reach the bootstrap feed',
    bsProj && (bsProj.domains || []).includes('Space Law'), bsProj && bsProj.domains);

  // L3: the real undertakings renderer (mock-loader.js), run against the live payload
  const rendered = {};
  const sandbox = {
    document: { getElementById: () => ({ textContent: '', style: {}, innerHTML: '' }) },
    setText: (id, v) => { rendered[id] = String(v); },
    setHtml: (id, v) => { rendered[id] = String(v); },
    escapeHtml: s => s,
    MOCK: bs.j,
    Number: Number, Math: Math, String: String, Array: Array, Object: Object, console: console
  };
  vm.createContext(sandbox);
  const loaderSrc = readFileSync(REPO + '/platform/mock-loader.js', 'utf8');
  vm.runInContext(extractFn(loaderSrc, 'renderProjectRows'), sandbox);
  const html = sandbox.renderProjectRows();
  r.check('the undertakings table renders the new project',
    /Audit M11 Project/.test(html) && /80%/.test(html), html.slice(0, 300));
  r.check('the rendered row shows the project role', /Contributor/.test(html), html.slice(0, 300));

  // ── 3. project applications ───────────────────────────────────────────
  const cell = sqlRows(DB_AUDIT, "SELECT id FROM cells WHERE type='Project Cell' LIMIT 1;")[0];
  const app = await req(AUDIT, 'POST', '/project-applications', os, {
    id: 'audit-m11-app', cell_id: cell.id, project_name: 'Audit M11 Project',
    applicant: 'Impostor', initials: 'XX', motivation: 'M11 apply', proposed_role: 'Contributor'
  });
  r.check('a member can apply to a project -> 200/201', app.status === 200 || app.status === 201, app);
  const appRow = sqlRows(DB_AUDIT, "SELECT id,applicant,initials,status,proposed_role FROM project_applications WHERE id='audit-m11-app';")[0];
  r.check('the application is stored with the session identity, not the claimed one',
    appRow && appRow.applicant === 'Oumo Samuel' && appRow.initials === 'OS' && appRow.status === 'pending', appRow);
  const apps = await req(AUDIT, 'GET', '/project-applications', sd);
  r.check('applications are listable', apps.status === 200 && Array.isArray(apps.j), apps);
  const bs2 = await req(AUDIT, 'GET', '/bootstrap', sd);
  r.check('project applications reach the bootstrap payload',
    Array.isArray(bs2.j.projectApplications) && bs2.j.projectApplications.some(a => a.id === 'audit-m11-app'),
    bs2.j.projectApplications);

  // ── 4. supervision: a project belongs to its circle's stewards ────────
  const sup = await req(AUDIT, 'POST', '/projects', sd, { id: 'audit-m11-supervised', title: 'Audit M11 Supervised', circle: 'space-law', progress: 10 });
  r.check('a steward can create a supervised project', sup.status === 200 || sup.status === 201, sup);
  const supRow = sqlRows(DB_AUDIT, "SELECT circle FROM projects WHERE id='audit-m11-supervised';")[0];
  r.check('the supervising circle is stored', supRow && supRow.circle === 'space-law', supRow);
  const foreignPatch = await req(AUDIT, 'PATCH', '/projects/audit-m11-supervised', zk, { progress: 50 });
  r.check('a steward of another circle cannot manage it -> 403', foreignPatch.status === 403, foreignPatch);
  const ownPatch = await req(AUDIT, 'PATCH', '/projects/audit-m11-supervised', sd, { progress: 50 });
  r.check('a steward of the supervising circle can manage it -> 200', ownPatch.status === 200, ownPatch);
  const bsSup = await req(AUDIT, 'GET', '/bootstrap', sd);
  const bsSupProj = (bsSup.j.projects || []).find(p => p.id === 'audit-m11-supervised');
  r.check('bootstrap exposes the supervising circle', bsSupProj && bsSupProj.circle === 'space-law', bsSupProj && bsSupProj.circle);

  const supApp = await req(AUDIT, 'POST', '/project-applications', os, {
    id: 'audit-m11-sup-app', cell_id: cell.id, project_name: 'Audit M11 Supervised', motivation: 'join', proposed_role: 'Contributor'
  });
  r.check('a member can apply to a supervised project', supApp.status === 200 || supApp.status === 201, supApp);
  const foreignAccept = await req(AUDIT, 'POST', '/project-applications/audit-m11-sup-app/accept', zk);
  r.check('a steward of another circle cannot accept -> 403', foreignAccept.status === 403, foreignAccept);
  const accept = await req(AUDIT, 'POST', '/project-applications/audit-m11-sup-app/accept', sd);
  r.check('a steward of the supervising circle accepts -> 200', accept.status === 200 && accept.j.status === 'accepted', accept);
  const appStatus = sqlRows(DB_AUDIT, "SELECT status FROM project_applications WHERE id='audit-m11-sup-app';")[0];
  r.check('the application is accepted', appStatus && appStatus.status === 'accepted', appStatus);
  const seatedTeam = sqlRows(DB_AUDIT, `SELECT role,user_id FROM cell_team WHERE cell_id='${cell.id}' AND initials='OS';`);
  r.check('accepting seats the applicant on the project team with the proposed role',
    seatedTeam.length === 1 && seatedTeam[0].role === 'Contributor', seatedTeam);
  const twice = await req(AUDIT, 'POST', '/project-applications/audit-m11-sup-app/accept', sd);
  r.check('a decided application cannot be re-decided -> 409', twice.status === 409, twice);
  await req(AUDIT, 'POST', '/project-applications', os, { id: 'audit-m11-sup-app2', project_name: 'Audit M11 Supervised', motivation: 'join2' });
  const reject = await req(AUDIT, 'POST', '/project-applications/audit-m11-sup-app2/reject', sd);
  r.check('a steward can reject -> 200', reject.status === 200 && reject.j.status === 'rejected', reject);

  r.save();
  process.exit(r.failures.length ? 1 : 0);
}
main().catch(e => { console.error('SCRIPT ERROR', e); process.exit(2); });
