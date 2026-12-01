import test from 'node:test';
import assert from 'node:assert/strict';
import { chiama } from './_http.js';
import { dbProva } from './_db.js';
import { conSessione } from './_flussi.js';
import { q } from '../api/_db.js';
import { martediDi, scadenza, giorno } from '../api/_settimana.js';
import richieste from '../api/richieste.js';
import { chiudi } from '../api/chiusura.js';
import prodotti from '../public/prodotti.json' with { type: 'json' };

await dbProva();
const a = await conSessione('Anna');
const ora = iso => { globalThis.__ora = () => new Date(iso); };
const VERDURA = { cat: 'Verdura', nome: prodotti.reparti.Cucina.Verdura[0][0], q: 2 };
const FRUTTA = { cat: 'Frutta', nome: prodotti.reparti.Cucina.Frutta[0][0], q: 1 };
const PASSATA = { cat: 'Pomodoro', nome: 'Passata di pomodoro', q: 3 };
const corpo = (righe, altro) => ({ sede: 'Bianconi', reparto: 'Cucina', righe, altro, nota: 'n' });

test('Tuesday 17:00 Rome cut-off, day names', () => {
  assert.equal(martediDi(new Date('2026-12-08T15:59:59Z')), '2026-12-08');   // Tue 16:59 Rome
  assert.equal(martediDi(new Date('2026-12-08T16:00:00Z')), '2026-12-15');
  assert.equal(martediDi(new Date('2026-07-07T14:59:59Z')), '2026-07-07');   // summer time
  assert.equal(martediDi(new Date('2026-12-04T15:30:00Z')), '2026-12-08');
  assert.equal(scadenza('2026-12-08').toISOString(), '2026-12-08T16:00:00.000Z');
  assert.equal(scadenza('2026-07-07').toISOString(), '2026-07-07T15:00:00.000Z');
  assert.equal(scadenza('2026-12-04').toISOString(), '2026-12-04T15:00:00.000Z', 'Friday unchanged');
  assert.deepEqual([giorno('2026-12-08'), giorno('2026-12-11')], ['martedì', 'venerdì']);
});

test('Saturday to Tuesday 17:00: fruit and veg go on Tuesday, the rest and Altro on Friday', async () => {
  ora('2026-12-07T10:00:00Z');   // Monday
  const r = await chiama(richieste, 'POST', corpo([VERDURA, PASSATA, FRUTTA], { nome: 'Rucola selvatica', q: 1 }), {}, a.jar);
  assert.equal(r.code, 200);
  assert.deepEqual(r.body.parti.map(p => p.settimana), ['2026-12-08', '2026-12-11']);
  const righe = await q(`SELECT settimana::text, righe, nota FROM richieste WHERE id = ANY($1::int[]) ORDER BY settimana`, [r.body.parti.map(p => p.id)]);
  assert.deepEqual(righe[0].righe.map(x => x.cat), ['Verdura', 'Frutta']);
  assert.deepEqual(righe[1].righe.map(x => x.cat), ['Pomodoro', 'Altro']);
  assert.ok(righe.every(x => x.nota === 'n'), 'the note goes with both parts');
  // only veg: one Tuesday request
  assert.deepEqual((await chiama(richieste, 'POST', corpo([VERDURA]), {}, a.jar)).body.parti.map(p => p.settimana), ['2026-12-08']);
});

test('Tuesday 17:00 to Friday 16:00: everything on Friday, in one request', async () => {
  ora('2026-12-09T10:00:00Z');   // Wednesday
  const r = await chiama(richieste, 'POST', corpo([VERDURA, PASSATA]), {}, a.jar);
  assert.deepEqual(r.body.parti.map(p => p.settimana), ['2026-12-11']);
});

test('a Tuesday request edits only with Tuesday categories, until Tuesday 17:00', async () => {
  ora('2026-12-14T10:00:00Z');   // Monday
  const { parti } = (await chiama(richieste, 'POST', corpo([VERDURA]), {}, a.jar)).body;
  const sua = { query: { id: String(parti[0].id) } };
  assert.equal((await chiama(richieste, 'PUT', corpo([VERDURA, PASSATA]), sua, a.jar)).code, 400);
  assert.equal((await chiama(richieste, 'PUT', corpo([VERDURA], { nome: 'x', q: 1 }), sua, a.jar)).code, 400, 'no Altro on Tuesday');
  assert.equal((await chiama(richieste, 'PUT', corpo([VERDURA, FRUTTA]), sua, a.jar)).code, 200);
  ora('2026-12-15T16:00:01Z');   // Tuesday 17:00:01 Rome
  assert.equal((await chiama(richieste, 'PUT', corpo([FRUTTA]), sua, a.jar)).code, 409);
});

test('the Tuesday close makes its own orders and its own email', async () => {
  await q(`DELETE FROM richieste`); await q(`DELETE FROM ordini`); await q(`DELETE FROM settimane`);
  ora('2026-12-21T10:00:00Z');   // Monday
  await chiama(richieste, 'POST', corpo([VERDURA, PASSATA]), {}, a.jar);
  const email = [];
  Object.assign(process.env, { VERCEL_ENV: 'production', RESEND_API_KEY: 're_x', ORDINI_DA: 'Ordini <o@x.it>', ORDINI_A: 'g@x.it' });
  globalThis.fetch = async (url, o) => { email.push(JSON.parse(o.body)); return { ok: true }; };
  try {
    assert.deepEqual((await chiudi(new Date('2026-12-22T16:00:30Z'))).chiuse, [], 'not before 17:01');
    assert.deepEqual(await chiudi(new Date('2026-12-22T16:02:00Z')), { chiuse: ['2026-12-22'], email: true });
    const ordini = await q(`SELECT settimana::text, reparto, righe FROM ordini`);
    assert.equal(ordini.length, 1);
    assert.deepEqual(ordini[0].righe.map(r => r.cat), ['Verdura']);
    assert.equal(email[0].subject, 'Ordine di martedì pronto, da approvare');
    assert.match(email[0].text, /martedì 22\/12/);
    assert.deepEqual((await chiudi(new Date('2026-12-25T15:02:00Z'))).chiuse, ['2026-12-25'], 'Friday still closes the rest');
  } finally { process.env.VERCEL_ENV = 'development'; }
});

test('prova button closes only the next open order', async () => {
  await q(`DELETE FROM richieste`); await q(`DELETE FROM ordini`); await q(`DELETE FROM settimane`);
  ora('2026-12-28T10:00:00Z');   // Monday
  await chiama(richieste, 'POST', corpo([VERDURA, PASSATA]), {}, a.jar);
  assert.deepEqual((await chiudi(new Date('2026-12-28T10:00:00Z'), { forza: true })).chiuse, ['2026-12-29']);
  assert.deepEqual((await chiudi(new Date('2026-12-28T10:00:00Z'), { forza: true })).chiuse, ['2027-01-01']);
  // the next request skips the closed Tuesday
  assert.deepEqual((await chiama(richieste, 'POST', corpo([VERDURA]), {}, a.jar)).body.parti.map(p => p.settimana), ['2027-01-05']);
});
