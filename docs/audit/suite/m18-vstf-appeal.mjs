// M18 — vSTF appeal audit
// Closed verification -> appeal reopens a fresh bench on the same verification.
// Self appeal restores Wh/Ws to pre-verification and unverifies the claims;
// a third-party appeal keeps the verification and holds the bench for jSTF.
import { AUDIT, DB_AUDIT, req, login, sqlRows, sql, Report } from './lib.mjs';

const r = new Report('m18-vstf-appeal');

async function seatCase(caseId, n = 3) {
  const cands = sqlRows(DB_AUDIT, `SELECT user_id, initials FROM stf_candidates WHERE stf_id='stf-${caseId}';`);
  const out = [];
  for (const c of cands.slice(0, n)) {
    const tok = await login(AUDIT, `${c.user_id}@solis.local`);
    const res = await req(AUDIT, 'POST', `/cells/${caseId}/jstf-membership`, tok, { decision: 'accept' });
    out.push({ userId: c.user_id, token: tok, res });
  }
  return { cands, out };
}

async function seatAstf(astfId, n = 3) {
  const cands = sqlRows(DB_AUDIT, `SELECT user_id FROM stf_candidates WHERE stf_id='stf-${astfId}';`);
  const tokens = [];
  for (const c of cands.slice(0, n)) {
    const tok = await login(AUDIT, `${c.user_id}@solis.local`);
    const res = await req(AUDIT, 'POST', `/cells/${astfId}/astf-membership`, tok, { decision: 'accept' });
    tokens.push({ userId: c.user_id, token: tok, res });
  }
  return { cands, tokens };
}

async function main() {
  const sd = await login(AUDIT, 'sd@solis.local');   // steward / assessor
  const os = await login(AUDIT, 'os@solis.local');   // ordinary member
  const mt = await login(AUDIT, 'mt@solis.local');   // candidate (Mwenda Thomas)
  const nc = await login(AUDIT, 'nc@solis.local');   // second assessor
  const aj = await login(AUDIT, 'aj@solis.local');   // candidate (Akello Jane)
  const zk = await login(AUDIT, 'zk@solis.local');   // neutral assessor
  const host = sqlRows(DB_AUDIT, "SELECT id FROM cells WHERE type='Circle Cell' ORDER BY id LIMIT 1;")[0];
  const hostId = host && host.id;
  r.check('a circle cell exists to host vSTF claims', !!hostId, host);

  // ── A. self appeal: undo the close ────────────────────────────────────
  const mtRow = sqlRows(DB_AUDIT, "SELECT id FROM users WHERE name='Mwenda Thomas';")[0];
  const before = sqlRows(DB_AUDIT, `SELECT wh, ws, verified FROM user_competence WHERE user_id='${mtRow.id}' AND domain='Remote Sensing';`)[0];
  const s1 = await req(AUDIT, 'POST', `/cells/${hostId}/spawn-vstf`, sd, {
    vstfType: 'competence-claim', candidateName: 'Mwenda Thomas', candidateInitials: 'MT',
    circleName: 'Remote Sensing Circle', minAssessors: 2, domains: ['Remote Sensing']
  });
  const v1 = s1.j.vstfId;
  const evals = [{ domain: 'Remote Sensing', evaluated: true }];
  await req(AUDIT, 'POST', `/cells/${v1}/vstf-assessment`, sd, { domainEvals: evals, comment: 'm18 a' });
  const done1 = await req(AUDIT, 'POST', `/cells/${v1}/vstf-assessment`, nc, { domainEvals: evals, comment: 'm18 b' });
  r.check('setup: competence verification completes', done1.status === 200 && done1.j.complete === true, done1);
  const postVerify = sqlRows(DB_AUDIT, `SELECT wh, ws, verified FROM user_competence WHERE user_id='${mtRow.id}' AND domain='Remote Sensing';`)[0];

  const resBefore = JSON.parse(sqlRows(DB_AUDIT, `SELECT resolution FROM cells WHERE id='${v1}';`)[0].resolution || '{}');
  const staleRes = Object.assign({}, resBefore, { completedAt: '2020-01-01T00:00:00.000Z' });
  sql(DB_AUDIT, `UPDATE cells SET resolution='${JSON.stringify(staleRes).replace(/'/g, "''")}' WHERE id='${v1}';`);
  const staleAppeal = await req(AUDIT, 'POST', `/cells/${v1}/vstf-appeal`, mt, {});
  r.check('a self appeal past the grace window -> 403', staleAppeal.status === 403, staleAppeal);
  sql(DB_AUDIT, `UPDATE cells SET resolution='${JSON.stringify(resBefore).replace(/'/g, "''")}' WHERE id='${v1}';`);
  const appeal1 = await req(AUDIT, 'POST', `/cells/${v1}/vstf-appeal`, mt, { reason: 'm18 self' });
  r.check('candidate self-appeals a closed verification -> 201, self',
    appeal1.status === 201 && appeal1.j.self === true && !!appeal1.j.appealVstfId, appeal1);
  const v1res = sqlRows(DB_AUDIT, `SELECT resolution FROM cells WHERE id='${v1}';`)[0];
  r.check('the appealed session records the reopen', /"reopenedAs"/.test(v1res.resolution || ''), v1res);
  const restored = sqlRows(DB_AUDIT, `SELECT wh, ws, verified FROM user_competence WHERE user_id='${mtRow.id}' AND domain='Remote Sensing';`)[0];
  const norm = v => ({ wh: String(Number(v.wh) || 0), ws: String(Number(v.ws) || 0), verified: String(Number(v.verified) || 0) });
  r.check('self appeal restores Wh/Ws to pre-verification',
    before && restored && norm(restored).wh === norm(before).wh && norm(restored).ws === norm(before).ws,
    { before, postVerify, restored });
  r.check('self appeal leaves the claims unverified', restored && Number(restored.verified) === 0, restored);

  const reopened = sqlRows(DB_AUDIT, `SELECT status, source, meta FROM cells WHERE id='${appeal1.j.appealVstfId}';`)[0];
  r.check('a fresh vSTF on the same verification is reopened',
    reopened && reopened.status === 'Pending Assessment' && /"appealOf"/.test(reopened.source || ''), reopened);
  const reopenedMeta = JSON.parse((reopened && reopened.meta) || '{}');
  r.check('the reopened session is prefilled with the prior aggregate',
    !!(reopenedMeta.prefilled && reopenedMeta.prefilled.aggregate), reopenedMeta.prefilled);
  r.check('prior assessor identities are prefilled when the setting allows',
    Array.isArray(reopenedMeta.prefilled && reopenedMeta.prefilled.assessors) && reopenedMeta.prefilled.assessors.length >= 1,
    reopenedMeta.prefilled && reopenedMeta.prefilled.assessors);
  const excl = await req(AUDIT, 'POST', `/cells/${appeal1.j.appealVstfId}/vstf-assessment`, sd, { domainEvals: evals, comment: 'prior' });
  r.check('a prior assessor cannot sit on the appeal bench -> 403', excl.status === 403, excl);
  const again = await req(AUDIT, 'POST', `/cells/${v1}/vstf-appeal`, os, {});
  r.check('a second appeal while one is open -> 409', again.status === 409, again);
  const openAppeal = await req(AUDIT, 'POST', `/cells/${appeal1.j.appealVstfId}/vstf-appeal`, os, {});
  r.check('an open (not closed) verification cannot be appealed -> 400', openAppeal.status === 400, openAppeal);

  // ── B. third-party appeal: keep the verification, hold for jSTF ───────
  const ajRow = sqlRows(DB_AUDIT, "SELECT id FROM users WHERE name='Akello Jane';")[0];
  const ajBefore = sqlRows(DB_AUDIT, `SELECT wh, ws, verified FROM user_competence WHERE user_id='${ajRow.id}' AND domain='Space Law';`)[0];
  const s2 = await req(AUDIT, 'POST', `/cells/${hostId}/spawn-vstf`, sd, {
    vstfType: 'competence-claim', candidateName: 'Akello Jane', candidateInitials: 'AJ',
    circleName: 'Space Law Circle', minAssessors: 2, domains: ['Space Law']
  });
  const v2 = s2.j.vstfId;
  const ev2 = [{ domain: 'Space Law', evaluated: true }];
  await req(AUDIT, 'POST', `/cells/${v2}/vstf-assessment`, sd, { domainEvals: ev2, comment: 'm18 c' });
  await req(AUDIT, 'POST', `/cells/${v2}/vstf-assessment`, nc, { domainEvals: ev2, comment: 'm18 d' });
  const ajPost = sqlRows(DB_AUDIT, `SELECT wh, ws, verified FROM user_competence WHERE user_id='${ajRow.id}' AND domain='Space Law';`)[0];
  sql(DB_AUDIT, "UPDATE system_settings SET vstf_appeal_show_prior_identities=0 WHERE id=1;");
  const appeal2 = await req(AUDIT, 'POST', `/cells/${v2}/vstf-appeal`, os, { reason: 'm18 third party' });
  r.check('a third party appeals a closed verification -> 201, not self',
    appeal2.status === 201 && appeal2.j.self === false && !!appeal2.j.appealVstfId, appeal2);
  const a2meta = JSON.parse(sqlRows(DB_AUDIT, `SELECT meta FROM cells WHERE id='${appeal2.j.appealVstfId}';`)[0].meta || '{}');
  r.check('with the setting off, prior identities are not prefilled',
    a2meta.prefilled && a2meta.prefilled.aggregate && !a2meta.prefilled.assessors, a2meta.prefilled);
  sql(DB_AUDIT, "UPDATE system_settings SET vstf_appeal_show_prior_identities=1 WHERE id=1;");
  const ajAfter = sqlRows(DB_AUDIT, `SELECT wh, ws, verified FROM user_competence WHERE user_id='${ajRow.id}' AND domain='Space Law';`)[0];
  r.check('third-party appeal does not reset the verification',
    JSON.stringify(ajPost) === JSON.stringify(ajAfter) && Number(ajAfter.verified) === 1, { ajBefore, ajPost, ajAfter });
  const held = await req(AUDIT, 'POST', `/cells/${appeal2.j.appealVstfId}/vstf-assessment`, os, { domainEvals: ev2, comment: 'held?' });
  r.check('the reopened bench is held pending jSTF -> 403',
    held.status === 403 && /jSTF|reverification/i.test((held.j && held.j.error) || ''), held);

  // ── C. jSTF approves reverification -> the bench unblocks ─────────────
  const rMeta = JSON.parse(sqlRows(DB_AUDIT, `SELECT meta FROM cells WHERE id='${appeal2.j.appealVstfId}';`)[0].meta || '{}');
  const thr = rMeta.jstfThreadId;
  r.check('third-party appeal records a jSTF intake thread', !!thr, rMeta);
  const esc = await req(AUDIT, 'POST', '/jstf/escalate', sd, { threadId: thr });
  r.check('steward escalates the appeal -> jSTF case', esc.status === 201 && !!esc.j.jstfId, esc);
  const jid = esc.j.jstfId;
  const seated = await seatCase(jid, 3);
  r.check('jSTF adjudicators seat', seated.out.length >= 3 && seated.out.every(x => x.res.status === 200), seated.out.map(x => x.res));
  const jdraft = await req(AUDIT, 'POST', `/cells/${jid}/resolution-draft`, seated.out[0].token, {
    type: 'system-bound', description: 'Approve reverification of the appealed verification',
    systemActions: [{ kind: 'reverify_competences', domains: ['Space Law'] }]
  });
  r.check('jSTF team drafts a reverification resolution', jdraft.status === 200, jdraft);
  await req(AUDIT, 'POST', `/cells/${jid}/draft-vote`, seated.out[0].token, { stance: 'endorse' });
  const e2 = await req(AUDIT, 'POST', `/cells/${jid}/draft-vote`, seated.out[1].token, { stance: 'endorse' });
  r.check('team endorsement reaches majority', e2.status === 200 && e2.j.approved === true, e2);
  const vd = await req(AUDIT, 'POST', `/cells/${jid}/jstf-verdict`, seated.out[0].token, {
    description: 'Approve reverification of the appealed verification.',
    systemActions: [{ kind: 'reverify_competences', domains: ['Space Law'] }]
  });
  r.check('jSTF files a reverification verdict', vd.status === 200 && !!vd.j.astfId, vd);
  const stillHeld = await req(AUDIT, 'POST', `/cells/${appeal2.j.appealVstfId}/vstf-assessment`, zk, { domainEvals: ev2, comment: 'pending aSTF' });
  r.check('the bench stays held until the verdict aSTF audit completes', stillHeld.status === 403, stillHeld);
  const ajCompBefore = sqlRows(DB_AUDIT, "SELECT domain, verified FROM user_competence WHERE user_id='aj';");
  const aSeat = await seatAstf(vd.j.astfId, 3);
  r.check('judicial aSTF assessors seat', aSeat.tokens.length >= 1 && aSeat.tokens.every(t => t.res.status === 200), aSeat.tokens.map(t => t.res));
  const aRubric = { dueDiligence: 8, justice: 8, proportionality: 5, integrity: 5 };
  for (const t of aSeat.tokens) await req(AUDIT, 'POST', `/cells/${vd.j.astfId}/astf-verdict`, t.token, { verdict: 'approved', rubric: aRubric, rationale: 'm18 audit approval' });
  const caseAfter = sqlRows(DB_AUDIT, `SELECT status FROM cells WHERE id='${jid}';`)[0];
  r.check('aSTF approval applies the jSTF verdict', caseAfter && caseAfter.status === 'Resolution Applied', caseAfter);
  const ajCompAfter = sqlRows(DB_AUDIT, "SELECT domain, verified FROM user_competence WHERE user_id='aj';");
  const slAfter = ajCompAfter.find(x => x.domain === 'Space Law');
  const othersChanged = ajCompAfter.filter(x => x.domain !== 'Space Law').filter(x => { const b = ajCompBefore.find(y => y.domain === x.domain); return !b || b.verified !== x.verified; });
  r.check('jSTF marks only the selected claim unverified', !!slAfter && Number(slAfter.verified) === 0 && othersChanged.length === 0, { ajCompBefore, ajCompAfter });
  const spawned = sqlRows(DB_AUDIT, "SELECT id, source, meta FROM cells WHERE type='vSTF Cell' AND source LIKE '%jstf-verdict%' ORDER BY id DESC LIMIT 1;")[0];
  r.check('the verdict is recorded as a vSTF claim submission for the marked claim',
    spawned && /Space Law/.test(spawned.meta || '') && /jstf-verdict/.test(spawned.source || ''), spawned);
  const unblocked = await req(AUDIT, 'POST', `/cells/${appeal2.j.appealVstfId}/vstf-assessment`, zk, { domainEvals: ev2, comment: 'after jSTF' });
  r.check('the bench unblocks after the jSTF verdict is applied', unblocked.status === 200, unblocked);

  r.save();
  process.exit(r.failures.length ? 1 : 0);
}
main().catch(e => { console.error('SCRIPT ERROR', e); process.exit(2); });
