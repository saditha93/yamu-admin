import { ConflictException } from '@nestjs/common';
import { Database } from './database.js';

export type CommissionProvider = 'payhere' | 'lankaqr';

// Only called after authenticating the provider notification. Serialize with
// manual settlements and payouts. A late real payment becomes driver credit.
export async function reconcileCommission(db: Database, provider: CommissionProvider,
  reference: string, amountMinor: number, transactionId: string | null,
  state: 'paid' | 'failed' | 'reversed') {
  await db.transaction(async client => {
    const payment = (await client.query(
      `SELECT * FROM yamu.commission_payments WHERE reference=$1 AND provider=$2 FOR UPDATE`,
      [reference,provider])).rows[0];
    if (!payment || payment.amount_minor !== amountMinor ||
        (state !== 'failed' && !transactionId?.trim()) ||
        (payment.transaction_id && payment.transaction_id !== transactionId))
      throw new ConflictException('Commission payment details do not match.');
    if (payment.status === state || payment.status === 'reversed') return;
    if (state === 'failed' && payment.status !== 'pending') return;
    if (state !== 'reversed' && payment.status !== 'pending') throw new ConflictException('Closed payment. Reconcile with provider.');
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text,23))',[payment.driver_id]);
    if(provider==='lankaqr'&&state==='paid')await reserveBankConfirmation(client,transactionId!,reference,amountMinor);
    await client.query('UPDATE yamu.commission_payments SET status=$2,transaction_id=$3 WHERE reference=$1',
      [reference,state,state === 'failed' ? null : transactionId]);
    if (state === 'failed' || (state === 'reversed' && payment.status !== 'paid')) return;
    await client.query(
      `INSERT INTO yamu.finance_events(id,driver_id,actor_id,kind,amount_minor,reference)
       VALUES(gen_random_uuid(),$1,$1,$2,$3,$4)`,
      [payment.driver_id,state === 'paid' ? 'settlement' : 'adjustment',
       state === 'paid' ? -amountMinor : amountMinor,reference]);
  });
}

export async function reserveBankConfirmation(client:import('pg').PoolClient,transactionId:string,reference:string,amountMinor:number){
  const inserted=await client.query(
    'INSERT INTO yamu.bank_confirmations(transaction_id,reference,amount_minor) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',
    [transactionId,reference,amountMinor]);
  if(!inserted.rowCount)throw new ConflictException('Bank transaction already used.');
}
