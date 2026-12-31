import { HttpException, HttpStatus } from '@nestjs/common';
import type { Database } from './database.js';

const perMinute = {registration: 8, maps: 30, fares: 20, ride_call: 5, screen_error: 4};

// Use the database clock and row lock so all API instances count the same window.
export async function countRequest(db:Database,subject:string,operation:keyof typeof perMinute){
  const result=await db.pool.query(`
    INSERT INTO yamu.request_windows AS w(subject,operation,started_at,attempts)
    VALUES ($1,$2,statement_timestamp(),1)
    ON CONFLICT(subject,operation) DO UPDATE SET
      attempts=CASE WHEN excluded.started_at>=w.started_at+interval '1 minute' THEN 1 ELSE w.attempts+1 END,
      started_at=CASE WHEN excluded.started_at>=w.started_at+interval '1 minute' THEN excluded.started_at ELSE w.started_at END
    WHERE w.attempts<$3 OR excluded.started_at>=w.started_at+interval '1 minute'
    RETURNING attempts`,[subject,operation,perMinute[operation]]);
  if(!result.rowCount)throw new HttpException('Too many requests. Try again in a minute.',HttpStatus.TOO_MANY_REQUESTS);
}
